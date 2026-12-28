import { receiptFor } from './receipts';
import {
	partialRead,
	posttuRequest,
	posttuFailure,
	isPosttuFailure,
} from './responses';
import { NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	IExecuteFunctions,
	INodeProperties,
	INodePropertyOptions,
} from 'n8n-workflow';
import {
	operations as catalog,
	type Operation,
	type Field,
	type Row,
} from './catalog';
import {
	perform,
	finalizeUpload,
	type Transport,
	type FileTransport,
} from './operations';

// Filter once so the editor, AI tools and execution all use the same actions.
export const removedActions = new Map([
	['approve_posts', 'Approve this post in Posttu as a signed-in reviewer.'],
	['reject_posts', 'Reject this post in Posttu as a signed-in reviewer.'],
	[
		'retry_failed_broadcast',
		'Check broadcast progress and review failed recipients in Posttu.',
	],
]);
const operations = catalog.filter((op) => !removedActions.has(op.key));
const aliases: Record<string, string> = {
	list_posts: 'getAll',
	list_inbox: 'inbox',
	list_channels: 'channels',
};
const keyFor = (op: Operation): string => aliases[op.key] ?? op.key;
export const byName = new Map(operations.map((op) => [keyFor(op), op]));
const original: INodePropertyOptions[] = [
	{ name: 'Create Draft', value: 'draft', action: 'Create a draft' },
	{ name: 'Get', value: 'get', action: 'Get a post' },
	{ name: 'Publish Now', value: 'publish', action: 'Publish a post now' },
	{ name: 'Queue', value: 'queue', action: 'Queue a post for the next slot' },
	{ name: 'Schedule', value: 'schedule', action: 'Schedule a post' },
];
const param = (op: Operation, f: Field): string =>
	op.key === 'list_inbox' && f.key === 'type' ? 'inboxType' : f.key;
function field(op: Operation, f: Field): INodeProperties {
	const binary = f.kind === 'file';
	const channel = f.kind === 'channel';
	const props: INodeProperties = {
		displayName: binary
			? 'Input Binary Field'
			: channel
				? 'Channel Name or ID'
				: f.label,
		name: param(op, f),
		required: f.required,
		type: 'string',
		default: '',
		displayOptions: {
			show: {
				resource: [op.resource.toLowerCase()],
				operation: [keyFor(op)],
			},
			...(op.key === 'upload_media'
				? { hide: { resumeUpload: [{ _cnd: { exists: true } }] } }
				: {}),
		},
	};
	if (binary) props.default = 'data';
	if (f.hint) props.description = f.hint;
	if (channel) {
		props.type = 'options';
		props.typeOptions = { loadOptionsMethod: 'getAccounts' };
		props.description =
			'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>';
	} else if (f.choices) {
		props.type = 'options';
		props.options = [
			{ name: f.required ? 'Choose…' : 'Not Set', value: '' },
			...f.choices.map((value) => ({ name: value, value })),
		];
	} else if (f.kind === 'date') props.type = 'dateTime';
	else if (f.kind === 'number') {
		if (f.key === 'limit') {
			props.type = 'number';
			props.default =
				op.key === 'list_posts' || op.key === 'list_inbox' ? 50 : 20;
			props.typeOptions = { minValue: 1, maxValue: 100 };
		}
	} else if (f.kind === 'text' || f.kind === 'json')
		props.typeOptions = { rows: 4 };
	if (props.name === 'inboxType') props.default = 'COMMENT';
	if (op.key === 'list_channels') props.default = 'Yes';
	return props;
}
export function actionFields(): INodeProperties[] {
	const resources = [...new Set(operations.map((op) => op.resource))].sort();
	const fields: INodeProperties[] = [
		{
			displayName: 'Resource',
			name: 'resource',
			type: 'options',
			noDataExpression: true,
			default: 'post',
			options: resources.map((name) => ({ name, value: name.toLowerCase() })),
		},
	];
	for (const name of resources) {
		const actions = operations.filter((op) => op.resource === name);
		const options: INodePropertyOptions[] = actions.map((op) => ({
			name: aliases[op.key] ? 'Get Many' : op.label,
			value: keyFor(op),
			action: op.label,
			description: op.description,
		}));
		if (name === 'Post') options.push(...original);
		fields.push({
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			noDataExpression: true,
			default: keyFor(actions[0]),
			displayOptions: { show: { resource: [name.toLowerCase()] } },
			options: options.sort((a, b) => a.name.localeCompare(b.name)),
		});
		for (const op of actions)
			for (const f of op.fields) fields.push(field(op, f));
	}
	fields.push({
		displayName: 'Resume Media ID',
		name: 'resumeUpload',
		type: 'string',
		default: '',
		displayOptions: {
			show: { resource: ['media'], operation: ['upload_media'] },
		},
		description:
			'To finish an interrupted upload, enter its media ID. Leave blank to upload a new file.',
	});
	return fields;
}
export async function runAction(
	ctx: IExecuteFunctions,
	op: Operation,
	i: number,
): Promise<IDataObject[]> {
	const input: Row = {};
	const resume =
		op.key === 'upload_media'
			? String(ctx.getNodeParameter('resumeUpload', i, '') ?? '').trim()
			: '';
	if (!resume)
		for (const f of op.fields)
			input[f.key] = ctx.getNodeParameter(param(op, f), i, '');
	let file: FileTransport | undefined;
	if (op.key === 'upload_media' && !resume) {
		const bytes = await ctx.helpers.getBinaryDataBuffer(i, String(input.file));
		file = {
			bytes: bytes.length,
			async put(url, headers): Promise<void> {
				const res = await ctx.helpers
					.httpRequest({
						method: 'PUT',
						url,
						headers,
						body: bytes,
						disableFollowRedirect: true,
						returnFullResponse: true,
						ignoreHttpStatusErrors: true,
					})
					.catch(() => {
						throw new Error(
							'Upload unconfirmed. Check Posttu before retrying.',
						);
					});
				if (
					res.statusCode !== 412 &&
					(res.statusCode < 200 || res.statusCode >= 300)
				)
					throw new Error('Upload failed');
			},
		};
	}
	let metadata: IDataObject = {};
	let transferredId: string | undefined;
	const send: Transport = async ({
		method,
		path,
		params,
		headers,
	}): Promise<unknown> => {
		if (path === '/api/v1/media/finalize' && Array.isArray(params.mediaIds)) {
			transferredId = params.mediaIds[0];
		}
		const readOnly = method === 'GET' || op.scope.endsWith(':read');
		const body = await posttuRequest(
			ctx,
			{
				method,
				url: 'https://posttu.com' + path,
				headers,
				...(method === 'GET'
					? { qs: params as IDataObject }
					: { body: params as IDataObject }),
			},
			readOnly,
			readOnly ? undefined : receiptFor(op.key),
		);
		metadata = partialRead(body);
		return body;
	};
	let result: Row;
	try {
		result = resume
			? await finalizeUpload(send, resume)
			: await perform(op, input, send, file);
	} catch (error) {
		if (!transferredId) {
			if (isPosttuFailure(error))
				throw posttuFailure(ctx, error.details, error.message);
			throw new NodeOperationError(
				ctx.getNode(),
				error instanceof Error ? error : String(error),
				{ itemIndex: i },
			);
		}
		throw posttuFailure(
			ctx,
			{
				...(isPosttuFailure(error) ? error.details : {}),
				success: false,
				retryable: false,
				action: 'reconcile',
				mediaId: transferredId,
			},
			'Could not confirm media ID ' +
				transferredId +
				'. Check its status or use Resume Media ID to finish without uploading again.',
		);
	}
	const emptyCursor =
		typeof result.nextCursor === 'string' ? result.nextCursor : undefined;
	if (result.found === false)
		return metadata.partial ? [{ ...metadata, found: false }] : [];
	if (result.success === false) metadata.retryable = false;
	if (
		Array.isArray(result.items) &&
		!result.items.length &&
		op.outputs.includes('count') &&
		(metadata.partial || emptyCursor)
	)
		return [
			{
				...metadata,
				count: 0,
				items: [],
				hasMore: !!emptyCursor,
				nextCursor: emptyCursor ?? null,
			},
		];
	if (Array.isArray(result.items) && op.outputs.includes('count'))
		return result.items.map(
			(v: Row): IDataObject =>
				({
					...v,
					...metadata,
					nextCursor: result.nextCursor,
					hasMore: result.hasMore,
				}) as IDataObject,
		);
	return [{ ...result, ...metadata } as IDataObject];
}
