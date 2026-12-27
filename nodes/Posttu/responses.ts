import { NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
} from 'n8n-workflow';

type Context = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions;
type ObjectRow = Record<string, unknown>;

export function isObject(value: unknown): value is ObjectRow {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value: unknown): string | undefined {
	return typeof value === 'string' && /^[a-zA-Z0-9._:=-]{1,256}$/.test(value)
		? value
		: undefined;
}

function code(value: unknown): string | undefined {
	return typeof value === 'string' && /^[A-Z0-9_]{1,64}$/.test(value)
		? value
		: undefined;
}

function ids(...values: unknown[]): string[] {
	return [
		...new Set(values.flat().filter((v): v is string => !!identifier(v))),
	];
}

function retryDelay(header: unknown, body: ObjectRow): number | undefined {
	const seconds = [header, body.retryAfter, body.retryAfterSeconds].map(
		(value) => {
			if (typeof value === 'number') return value;
			if (typeof value !== 'string') return NaN;
			if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);
			return /^(?:[A-Za-z]{3}, |\d{4}-)/.test(value)
				? (Date.parse(value) - Date.now()) / 1000
				: NaN;
		},
	);
	const delays = seconds
		.map(Math.ceil)
		.filter((v) => Number.isSafeInteger(v) && v >= 0 && v <= 86400);
	return delays.length ? Math.max(...delays) : undefined;
}

function safeItems(items: unknown): IDataObject[] {
	if (!Array.isArray(items)) return [];
	return items
		.filter(isObject)
		.map((item) => ({
			...(Number.isSafeInteger(item.index)
				? { index: Number(item.index) }
				: {}),
			...(identifier(item.id) ? { id: identifier(item.id) } : {}),
			...(typeof item.accepted === 'boolean'
				? { accepted: item.accepted }
				: {}),
			...(typeof item.success === 'boolean' ? { success: item.success } : {}),
			...(typeof item.localSuccess === 'boolean'
				? { localSuccess: item.localSuccess }
				: {}),
			...(code(item.code) ? { code: code(item.code) } : {}),
		}))
		.filter((item) => Object.keys(item).length > 0);
}

export function partialRead(body: ObjectRow): IDataObject {
	if (body.partial !== true && body.outcome !== 'partial_read') return {};
	return {
		partial: true,
		retryable: false,
		outcome: 'partial_read',
		...(identifier(body.requestId)
			? { requestId: identifier(body.requestId) }
			: {}),
		warnings: safeItems(body.warnings),
	};
}

type Failure = NodeOperationError & { details: IDataObject };

function posttuFailure(
	ctx: Context,
	details: IDataObject,
	message: string,
): Failure {
	return Object.assign(
		new NodeOperationError(ctx.getNode(), message, {
			description: JSON.stringify(details),
		}),
		{ details },
	);
}

export function isPosttuFailure(error: unknown): error is Failure {
	return (
		error instanceof NodeOperationError &&
		'details' in error &&
		isObject(error.details)
	);
}

export async function posttuRequest(
	ctx: Context,
	options: IHttpRequestOptions,
	readOnly = options.method === 'GET',
	receipt?: 'message' | 'post' | 'bulk',
): Promise<ObjectRow> {
	let response: unknown;
	try {
		response = await ctx.helpers.httpRequestWithAuthentication.call(
			ctx,
			'posttuApi',
			{
				...options,
				json: true,
				disableFollowRedirect: true,
				returnFullResponse: true,
				ignoreHttpStatusErrors: true,
			},
		);
	} catch {
		// n8n transport errors can include signed URLs, request bodies and headers.
		throw posttuFailure(
			ctx,
			{
				success: false,
				code: 'TRANSPORT_ERROR',
				retryable: false,
				...(!readOnly ? { action: 'reconcile', outcome: 'unconfirmed' } : {}),
			},
			readOnly
				? 'Unable to reach Posttu.'
				: 'Posttu did not confirm this write. Check delivery before retrying.',
		);
	}
	const res = isObject(response) ? response : {};
	const status = typeof res.statusCode === 'number' ? res.statusCode : 0;
	if (status === 204 && options.method === 'DELETE') return { success: true };
	const headers = isObject(res.headers) ? res.headers : {};
	const body = isObject(res.body) ? res.body : {};
	const data = isObject(body.data) ? body.data : {};
	const requestId =
		identifier(body.requestId) ?? identifier(headers['x-request-id']);
	const outcomes = safeItems(body.outcomes);
	const receipts = safeItems(body.receipts);
	const messageIds = ids(
		...[
			data.messageIds,
			body.messageIds,
			body.message_ids,
			data.messageId,
			body.messageId,
		]
			.flat()
			.map((item) => (Number.isSafeInteger(item) ? String(item) : item)),
	);
	const postIds = ids(
		body.postIds,
		data.postIds,
		receipt === 'post' ? body.data : undefined,
		...(['post', 'bulk'].includes(receipt ?? '')
			? [...outcomes, ...receipts].map((o) => o.id)
			: []),
	);
	const groupId =
		identifier(body.bulkUploadGroupId) ?? identifier(data.bulkUploadGroupId);
	const ok = status >= 200 && status < 300;
	const partial =
		body.partial === true ||
		body.outcome === 'partial_write' ||
		body.code === 'PARTIAL_WRITE';
	const unconfirmed =
		body.outcome === 'unconfirmed' || body.code === 'UNCONFIRMED';
	const bulkIds = body.postIds ?? data.postIds;
	const missing =
		!isObject(res.body) ||
		(receipt === 'message' && !messageIds.length) ||
		(receipt === 'post' &&
			(!Array.isArray(body.data) ||
				!body.data.length ||
				!body.data.every(identifier))) ||
		(receipt === 'bulk' &&
			(!Array.isArray(bulkIds) ||
				!bulkIds.length ||
				!bulkIds.every(identifier)));
	if (
		ok &&
		body.success !== false &&
		body.outcome !== 'rejected' &&
		!(
			body.success !== true &&
			typeof body.error === 'string' &&
			body.error.length > 0
		) &&
		!missing &&
		!unconfirmed &&
		(readOnly || !partial)
	)
		return body;
	const reconcile =
		!readOnly &&
		(partial ||
			unconfirmed ||
			ok ||
			!status ||
			status === 408 ||
			(status === 409 && body.code !== 'CHANNEL_DISCONNECTED') ||
			status >= 500 ||
			messageIds.length ||
			postIds.length ||
			groupId);
	const delay = retryDelay(
		headers['retry-after'] ?? headers['Retry-After'],
		body,
	);
	const errorCode =
		code(body.code) ?? (ok && missing ? 'INVALID_RESPONSE' : undefined);
	const references = [...messageIds, ...postIds, ...(groupId ? [groupId] : [])];
	const summary = partial
		? 'Partial delivery'
		: body.error === 'Denied'
			? 'Denied'
			: status === 403
				? 'Check workspace access and permissions'
				: 'Posttu request failed';
	throw posttuFailure(
		ctx,
		{
			success: false,
			status,
			...(errorCode ? { code: errorCode } : {}),
			...(requestId ? { requestId } : {}),
			...(delay !== undefined ? { retryAfterSeconds: delay } : {}),
			...(partial ? { partial: true } : {}),
			...(reconcile
				? {
						action: 'reconcile',
						outcome: partial ? 'partial_write' : 'unconfirmed',
					}
				: {}),
			retryable:
				readOnly &&
				!partial &&
				!unconfirmed &&
				(body.retryable === true ||
					(status === 429 && body.retryable !== false)),
			...(messageIds.length ? { messageIds } : {}),
			...(postIds.length ? { postIds } : {}),
			...(groupId ? { bulkUploadGroupId: groupId } : {}),
			...(outcomes.length ? { outcomes } : {}),
			...(receipts.length ? { receipts } : {}),
		},
		[
			summary,
			'(HTTP ' + status + ')',
			errorCode,
			requestId,
			references.length ? 'IDs: ' + references.join(', ') : '',
			reconcile ? 'Check delivery before retrying.' : '',
		]
			.filter(Boolean)
			.join(' '),
	);
}
