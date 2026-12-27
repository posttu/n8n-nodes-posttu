const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Posttu } = require('./dist/nodes/Posttu/Posttu.node.js');
const node = new Posttu();
function context(rows, response, keep = false) {
	const calls = [];
	return {
		calls,
		getNode: () => ({ name: 'Posttu', type: 'posttu' }),
		getInputData: () => rows,
		getNodeParameter: (key, i) => rows[i][key],
		continueOnFail: () => keep,
		helpers: {
			async httpRequestWithAuthentication(name, options) {
				assert.equal(name, 'posttuApi');
				calls.push(options);
				if (options.returnFullResponse)
					return { statusCode: 200, body: response };
				return response;
			},
		},
	};
}
test('the editor and execution registry omit unsupported actions', () => {
	const { byName } = require('./dist/nodes/Posttu/actions.js');
	const fields = node.description.properties;
	const menus = fields.filter((f) => f.name === 'operation');
	const options = menus.flatMap((menu) => menu.options.map((o) => o.value));
	for (const key of ['approve_posts', 'reject_posts', 'retry_failed_broadcast']) {
		assert.equal(options.includes(key), false);
		assert.equal(byName.has(key), false);
		assert.equal(fields.some((f) => f.displayOptions?.show?.operation?.includes(key)), false);
	}
	for (const key of ['resume_broadcast', 'broadcast_progress', 'schedule', 'draft']) {
		assert.ok(options.includes(key));
	}
	for (const menu of menus) assert.ok(menu.options.some((o) => o.value === menu.default));
});

for (const operation of ['approve_posts', 'reject_posts', 'retry_failed_broadcast']) {
	test(operation + ' stops legacy workflows without an API call', async () => {
		const ctx = context([{ operation, channelId: 'ch', text: 'test' }]);
		await assert.rejects(node.execute.call(ctx), /in Posttu/);
		assert.equal(ctx.calls.length, 0);
	});
}

test('list pairs each result with its input', async () => {
	const ctx = context([{ operation: 'getAll', limit: 2 }], {
		data: [{ id: 'a' }, { id: 'b' }],
	});
	const [out] = await node.execute.call(ctx);
	assert.deepEqual(
		out.map((item) => item.pairedItem.item),
		[0, 0],
	);
	assert.deepEqual(ctx.calls[0].body, { limit: 2 });
});
test('load social channel choices', async () => {
	const ctx = context([], {
		data: [{ id: 'ch', username: 'demo', platform: 'LINKEDIN' }],
	});
	assert.deepEqual(await node.methods.loadOptions.getChannels.call(ctx), [
		{ name: 'LINKEDIN · demo', value: 'ch' },
	]);
});
test('invalid schedules make no requests and subsequent rows stay paired', async () => {
	const fields = { text: ' Hello ', channelId: ' ch ' };
	const timestamp = new Date(Date.now() + 86400000).toISOString();
	const ctx = context(
		[
			{ ...fields, operation: 'schedule', timestamp: 'bad' },
			{ ...fields, operation: 'draft' },
			{ ...fields, operation: 'schedule', timestamp },
		],
		{ data: ['p1'], success: true },
		true,
	);
	const [out] = await node.execute.call(ctx);
	assert.match(out[0].json.error, /future publish time/);
	assert.equal(out[2].pairedItem.item, 2);
	assert.deepEqual(
		ctx.calls.map((c) => c.body),
		[true, false].map((isDraft) => ({
			isDraft,
			postDetails: {
				channels: ['ch'],
				base: {
					text: 'Hello',
					shouldPostImmediately: false,
					...(isDraft ? {} : { timestamp }),
				},
			},
		})),
	);
});
test('failure is not an empty list', async () => {
	await assert.rejects(
		node.execute.call(
			context([{ operation: 'getAll', limit: 1 }], {
				success: false,
				error: 'Denied',
			}),
		),
		/Denied/,
	);
});
test('trigger subscribes, rejects missing credentials and unselected events, and removes its endpoint', async () => {
	const {
		PosttuTrigger,
	} = require('./dist/nodes/Posttu/PosttuTrigger.node.js');
	const trigger = new PosttuTrigger();
	const options = trigger.description.properties.find(
		(p) => p.name === 'events',
	).options;
	assert.ok(
		options.some((option) => option.value === 'post.publish.retry_scheduled'),
	);
	for (const event of ['post.publish.approved', 'post.publish.rejected'])
		assert.ok(options.some((option) => option.value === event));
	const hooks = trigger.webhookMethods.default;
	const state = {};
	const ctx = context([], { data: { id: 'ep_abc', deliveryToken: 'proof' } });
	const headers = { 'svix-id': 'msg_123' };
	const body = { type: 'post.publish.success' };
	Object.assign(ctx, {
		getMode: () => 'webhook',
		getWorkflowStaticData: () => state,
		getNodeWebhookUrl: () => 'https://example.org/events',
		getNodeParameter: () => ['post.publish.success'],
		getHeaderData: () => headers,
		getBodyData: () => body,
	});
	assert.equal(await hooks.checkExists.call(ctx), false);
	await hooks.create.call(ctx);
	assert.deepEqual(ctx.calls[0].body.events, [body.type]);
	assert.deepEqual(await trigger.webhook.call(ctx), {});
	headers['x-posttu-token'] = 'proof';
	assert.equal(
		(await trigger.webhook.call(ctx)).workflowData[0][0].json.deliveryId,
		'msg_123',
	);
	ctx.getMode = () => 'manual';
	assert.equal(await hooks.checkExists.call(ctx), false);
	assert.equal(ctx.calls.length, 1);
	assert.deepEqual(await trigger.webhook.call(ctx), {});
	ctx.getMode = () => 'webhook';
	body.type = 'inbox.message.created';
	assert.deepEqual(await trigger.webhook.call(ctx), {});
	await hooks.delete.call(ctx);
	assert.equal(ctx.calls[1].method, 'DELETE');
	assert.deepEqual(state, { manual: {} });
});
test('publish, queue and inbox use distinct request shapes', async () => {
	const ctx = context(
		['publish', 'queue'].map((operation) => ({
			operation,
			channelId: 'ch1',
			text: 'hello',
			additionalFields: { title: 'Title', firstComment: 'link', media: 'a,b' },
		})),
		{ data: ['p1'] },
	);
	await node.execute.call(ctx);
	assert.deepEqual(ctx.calls[0].body.postDetails.base, {
		text: 'hello',
		title: 'Title',
		media: ['a', 'b'],
		firstComment: 'link',
		shouldPostImmediately: true,
	});
	assert.equal(ctx.calls[1].body.postDetails.base.useNextSlot, true);
	const inbox = context(
		[{ operation: 'inbox', inboxType: 'COMMENT', limit: 10 }],
		{ data: [{ id: 'i', raw: {} }] },
	);
	const [rows] = await node.execute.call(inbox);
	assert.equal(inbox.calls[0].qs.type, 'COMMENT');
	assert.ok(!('raw' in rows[0].json));
});
test('post lookup matches the requested ID', async () => {
	const ctx = context([{ operation: 'get', postId: 'p_1' }], {
		data: { posts: [{ id: 'p_1', postStatus: 'DRAFT', raw: {} }] },
	});
	const [rows] = await node.execute.call(ctx);
	assert.equal(rows[0].json.postStatus, 'DRAFT');
	assert.ok(!('raw' in rows[0].json));
});

test('partial message errors retain delivery IDs for reconciliation', async () => {
	const ctx = context([
		{
			operation: 'send_message',
			channelId: 'ch1',
			platform: 'INSTAGRAM',
			chatId: 'chat1',
			idempotencyKey: 'event-1',
			message: 'Hello',
		},
	]);
	ctx.helpers.httpRequestWithAuthentication = async (name, req) => {
		assert.equal(req.ignoreHttpStatusErrors, true);
		return {
			statusCode: 502,
			body: {
				success: false,
				partial: true,
				error: 'Partial delivery',
				data: { messageIds: ['m1'] },
			},
		};
	};
	await assert.rejects(
		() => node.execute.call(ctx),
		/Partial delivery.*m1.*Check delivery/,
	);
});
test('partial writes are not repeated and keep only safe receipt fields', async () => {
	const ctx = context(
		[{ operation: 'publish', channelId: 'ch', text: 'hello' }],
		null,
		true,
	);
	ctx.helpers.httpRequestWithAuthentication = async (_name, req) => {
		ctx.calls.push(req);
		return {
			statusCode: 429,
			headers: { 'retry-after': '9', 'x-request-id': 'req_5' },
			body: {
				success: false,
				partial: true,
				code: 'PARTIAL_WRITE',
				retryAfter: 75,
				error: '<private>',
				data: ['p1'],
				retryable: true,
				outcomes: [
					{ index: 0, id: 'p1', accepted: true, details: 'private' },
					{ index: 1, success: false, code: 'UNCONFIRMED' },
				],
			},
		};
	};
	const [[{ json, pairedItem }]] = await node.execute.call(ctx);
	assert.equal(ctx.calls.length, 1);
	assert.equal(ctx.calls[0].disableFollowRedirect, true);
	assert.equal(pairedItem.item, 0);
	assert.equal(json.code, 'PARTIAL_WRITE');
	assert.equal(json.status, 429);
	assert.equal(json.retryable, false);
	assert.equal(json.retryAfterSeconds, 75);
	assert.equal(json.requestId, 'req_5');
	assert.equal(json.action, 'reconcile');
	assert.deepEqual(json.postIds, ['p1']);
	assert.deepEqual(json.outcomes, [
		{ index: 0, id: 'p1', accepted: true },
		{ index: 1, success: false, code: 'UNCONFIRMED' },
	]);
	assert.doesNotMatch(JSON.stringify(json), /private/);
});

test('empty partial list pages retain their cursor and warning codes', async () => {
	const ctx = context([{ operation: 'getAll', limit: 2 }], {
		success: true,
		partial: true,
		data: [],
		nextCursor: 'next=',
		warnings: [{ code: 'PARTIAL_READ', message: 'private' }],
	});
	const [[{ json }]] = await node.execute.call(ctx);
	assert.equal(json.partial, true);
	assert.equal(json.count, 0);
	assert.equal(json.nextCursor, 'next=');
	assert.equal(json.hasMore, true);
	assert.deepEqual(json.warnings, [{ code: 'PARTIAL_READ' }]);
});

test('unconfirmed sends and transport failures require reconciliation', async () => {
	const row = {
		operation: 'send_message',
		channelId: 'ch',
		platform: 'INSTAGRAM',
		chatId: 'chat',
		message: 'hello',
		idempotencyKey: 'event',
	};
	for (const response of [
		null,
		{ success: true, data: {} },
		{ success: false, error: 'private' },
	]) {
		const ctx = context([row], response, true);
		if (!response)
			ctx.helpers.httpRequestWithAuthentication = async () => {
				throw new Error('private');
			};
		const [[{ json }]] = await node.execute.call(ctx);
		assert.equal(json.retryable, false);
		assert.equal(json.action, 'reconcile');
		assert.doesNotMatch(JSON.stringify(json), /private/);
	}
});

test('a failed webhook lookup does not delete the existing subscription', async () => {
	const {
		PosttuTrigger,
	} = require('./dist/nodes/Posttu/PosttuTrigger.node.js');
	const hooks = new PosttuTrigger().webhookMethods.default;
	const events = ['post.publish.success'];
	const url = 'https://example.org/events';
	const state = {
		subscriptionId: 'ep_test',
		token: 'test',
		configuration: JSON.stringify([url, events]),
	};
	const ctx = Object.assign(context([], { success: false, error: 'private' }), {
		getMode: () => 'webhook',
		getWorkflowStaticData: () => state,
		getNodeWebhookUrl: () => url,
		getNodeParameter: () => events,
	});
	await assert.rejects(hooks.checkExists.call(ctx), /Posttu request failed/);
	assert.deepEqual(
		ctx.calls.map((req) => req.method),
		['GET'],
	);
	assert.equal(state.subscriptionId, 'ep_test');
});
