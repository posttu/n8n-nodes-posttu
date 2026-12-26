import { actionFields, byName, removedActions, runAction } from './actions';
import { intentHeaders, publication } from './operations';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodePropertyOptions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';

function isRecord(value: unknown): value is IDataObject {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

export class Posttu implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Posttu',
		name: 'posttu',
		usableAsTool: true,
		icon: { light: 'file:posttu.svg', dark: 'file:posttu.dark.svg' },
		group: ['output'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description: 'Manage social posts, inbox, media, broadcasts and reporting',
		defaults: { name: 'Posttu' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'posttuApi', required: true }],
		properties: [
			...actionFields(),
			{
				displayName: 'Post ID',
				name: 'postId',
				type: 'string',
				required: true,
				default: '',
				displayOptions: { show: { operation: ['get'] } },
			},
			{
				displayName: 'Channel Name or ID',
				name: 'channelId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getChannels' },
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				default: '',
				required: true,
				displayOptions: {
					show: { operation: ['draft', 'schedule', 'queue', 'publish'] },
				},
			},
			{
				displayName: 'Text',
				name: 'text',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				displayOptions: {
					show: { operation: ['draft', 'schedule', 'queue', 'publish'] },
				},
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: {
					show: { operation: ['draft', 'schedule', 'queue', 'publish'] },
				},
				options: [
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description:
							'Stable event and step ID for safely retrying the same request',
					},
					{
						displayName: 'First Comment',
						name: 'firstComment',
						type: 'string',
						default: '',
					},
					{
						displayName: 'Media IDs',
						name: 'media',
						type: 'string',
						default: '',
						description: 'Comma-separated IDs of uploaded Posttu media',
					},
					{ displayName: 'Title', name: 'title', type: 'string', default: '' },
				],
			},
			{
				displayName: 'Publish At',
				name: 'timestamp',
				type: 'dateTime',
				default: '',
				required: true,
				displayOptions: { show: { operation: ['schedule'] } },
			},
		],
	};

	methods = {
		loadOptions: {
			async getAccounts(
				this: ILoadOptionsFunctions,
			): Promise<INodePropertyOptions[]> {
				const result: unknown =
					await this.helpers.httpRequestWithAuthentication.call(
						this,
						'posttuApi',
						{
							method: 'GET',
							url: 'https://posttu.com/api/v1/channels/list',
							json: true,
						},
					);
				if (!isRecord(result) || !Array.isArray(result.data))
					throw new NodeOperationError(
						this.getNode(),
						'Unable to load accounts',
					);
				return result.data.filter(isRecord).map((row) => ({
					name:
						String(row.platform) +
						' · ' +
						String(row.username || row.displayName || row.id),
					value: String(row.id),
				}));
			},
			async getChannels(
				this: ILoadOptionsFunctions,
			): Promise<INodePropertyOptions[]> {
				const result: unknown =
					await this.helpers.httpRequestWithAuthentication.call(
						this,
						'posttuApi',
						{
							method: 'GET',
							url: 'https://posttu.com/api/v1/channels/list',
							qs: { onlySocialChannels: true },
							json: true,
						},
					);
				if (!isRecord(result) || !Array.isArray(result.data))
					throw new NodeOperationError(
						this.getNode(),
						'Unable to load channels',
					);
				return result.data.filter(isRecord).map(
					(channel: IDataObject): INodePropertyOptions => ({
						name:
							String(channel.platform) +
							' · ' +
							String(channel.username || channel.displayName || channel.id),
						value: String(channel.id),
					}),
				);
			},
		},
	};
	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const output: INodeExecutionData[] = [];
		const items = this.getInputData();
		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i);
				if (operation === 'get') {
					const postId = String(this.getNodeParameter('postId', i)).trim();
					if (!/^[a-zA-Z0-9_-]+$/.test(postId))
						throw new NodeOperationError(
							this.getNode(),
							'Enter a valid post ID',
							{ itemIndex: i },
						);
					const result: unknown =
						await this.helpers.httpRequestWithAuthentication.call(
							this,
							'posttuApi',
							{
								method: 'GET',
								url: 'https://posttu.com/api/v1/posts/' + postId,
								json: true,
							},
						);
					const post =
						isRecord(result) &&
						isRecord(result.data) &&
						Array.isArray(result.data.posts)
							? result.data.posts.find(
									(item: unknown): boolean =>
										isRecord(item) && item.id === postId,
								)
							: undefined;
					if (!isRecord(post))
						throw new NodeOperationError(this.getNode(), 'Post not found', {
							itemIndex: i,
						});
					const {
						id,
						text,
						title,
						platform,
						channelId,
						postStatus,
						scheduledFor,
						permalink,
						metrics,
					} = post;
					output.push({
						json: {
							id,
							text,
							title,
							platform,
							channelId,
							postStatus,
							scheduledFor,
							permalink,
							metrics,
						},
						pairedItem: { item: i },
					});
					continue;
				}
				const guidance = removedActions.get(String(operation));
				if (guidance)
					throw new NodeOperationError(this.getNode(), guidance, { itemIndex: i });
				const action = byName.get(String(operation));
				if (action) {
					for (const json of await runAction(this, action, i))
						output.push({ json, pairedItem: { item: i } });
					continue;
				}
				const channelId = String(this.getNodeParameter('channelId', i)).trim();
				const text = String(this.getNodeParameter('text', i)).trim();
				if (!channelId || !text)
					throw new NodeOperationError(
						this.getNode(),
						'Enter a channel ID and text',
						{ itemIndex: i },
					);
				const base: IDataObject = {
					text,
					shouldPostImmediately: operation === 'publish',
				};
				const extra = this.getNodeParameter('additionalFields', i, {});
				if (isRecord(extra)) {
					for (const field of ['title', 'firstComment'])
						if (typeof extra[field] === 'string' && extra[field].trim())
							base[field] = extra[field].trim();
					if (typeof extra.media === 'string')
						base.media = extra.media
							.split(',')
							.map((id: string): string => id.trim())
							.filter(Boolean);
				}
				if (operation === 'queue') base.useNextSlot = true;
				if (operation === 'schedule') {
					const date = new Date(String(this.getNodeParameter('timestamp', i)));
					if (!(date.getTime() > Date.now()))
						throw new NodeOperationError(
							this.getNode(),
							'Choose a future publish time',
							{ itemIndex: i },
						);
					base.timestamp = date.toISOString();
				} else if (
					operation !== 'draft' &&
					operation !== 'queue' &&
					operation !== 'publish'
				)
					throw new NodeOperationError(this.getNode(), 'Unknown operation', {
						itemIndex: i,
					});
				const body = {
					isDraft: operation === 'draft',
					postDetails: { base, channels: [channelId] },
				};
				const response: unknown =
					await this.helpers.httpRequestWithAuthentication.call(
						this,
						'posttuApi',
						{
							method: 'POST',
							url: 'https://posttu.com/api/v1/posts/create',
							headers: intentHeaders(
								isRecord(extra) ? extra.idempotencyKey : undefined,
							),
							body,
							json: true,
						},
					);
				if (
					!isRecord(response) ||
					response.success === false ||
					!Array.isArray(response.data)
				) {
					throw new NodeOperationError(
						this.getNode(),
						isRecord(response) && typeof response.error === 'string'
							? response.error
							: 'Invalid Posttu response',
						{ itemIndex: i },
					);
				}
				if (!response.data.length)
					throw new NodeOperationError(
						this.getNode(),
						'Posttu returned no post IDs',
						{ itemIndex: i },
					);
				const details = publication(response);
				for (const id of response.data) {
					output.push({
						json: {
							...details,
							id,
							scheduledFor: response.scheduledFor ?? null,
						} as IDataObject,
						pairedItem: { item: i },
					});
				}
			} catch (error) {
				if (!this.continueOnFail())
					throw new NodeOperationError(
						this.getNode(),
						error instanceof Error ? error : String(error),
						{ itemIndex: i },
					);
				output.push({
					json: {
						error: error instanceof Error ? error.message : String(error),
					},
					pairedItem: { item: i },
				});
			}
		}
		return [output];
	}
}
