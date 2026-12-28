import { NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
} from 'n8n-workflow';

import { isObject, responseFailure, type Receipt } from './receipts';
export { isObject, partialRead } from './receipts';
type Context = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions;
type ObjectRow = Record<string, unknown>;

type Failure = NodeOperationError & { details: IDataObject };

export function posttuFailure(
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
	receipt?: Receipt,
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
	const failure = responseFailure(res.body, status, headers, readOnly, receipt);
	if (failure) throw posttuFailure(ctx, failure.details, failure.message);
	return isObject(res.body) ? res.body : {};
}
