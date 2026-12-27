import { isObject, posttuRequest, isPosttuFailure } from './responses';
import { inboxFields, inboxEvents } from './operations';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import aliases from './aliases.json';
import catalog from './events.json';

function selectedEvents(ctx: IHookFunctions | IWebhookFunctions): string[] {
	const selection = ctx.getNodeParameter('eventPreset', 'custom');
	const preset = inboxEvents.find((e) => e.event === selection);
	if (preset) return [preset.event];
	if (typeof selection === 'string' && selection !== 'custom') return [];
	const events = ctx.getNodeParameter('events', []);
	return Array.isArray(events) ? events.map(String) : [];
}

const base = 'https://posttu.com/api/v1/webhooks';
// Manual test callbacks must never replace a live workflow subscription.
function stateFor(ctx: IHookFunctions | IWebhookFunctions): IDataObject {
	const root = ctx.getWorkflowStaticData('node');
	if (ctx.getMode() !== 'manual') return root;
	if (!root.manual) root.manual = {};
	return root.manual as IDataObject;
}
async function remove(ctx: IHookFunctions, state: IDataObject): Promise<void> {
	if (typeof state.subscriptionId !== 'string') return;
	await posttuRequest(ctx, {
		method: 'DELETE',
		url: base + '/' + encodeURIComponent(state.subscriptionId),
		json: true,
	});
	delete state.subscriptionId;
	delete state.token;
	delete state.configuration;
}
export class PosttuTrigger implements INodeType {
	description: INodeTypeDescription = {
		name: 'posttuTrigger',
		displayName: 'Posttu Trigger',
		icon: { light: 'file:posttu.svg', dark: 'file:posttu.dark.svg' },
		group: ['trigger'],
		subtitle:
			'={{$parameter["eventPreset"] === "custom" ? ($parameter["events"] || []).join(", ") : $parameter["eventPreset"]}}',
		version: 1,
		description:
			'Start a workflow when selected Posttu workspace events arrive',
		defaults: { name: 'Posttu Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'posttuApi', required: true }],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'events',
			},
		],
		properties: [
			{
				displayName: 'Trigger On',
				name: 'eventPreset',
				required: true,
				type: 'options',
				noDataExpression: true,
				default: 'custom',
				options: [
					{ name: 'Workspace Events', value: 'custom' },
					...inboxEvents.map((e) => ({ name: e.label, value: e.event })),
				],
			},
			{
				displayName: 'Events',
				name: 'events',
				displayOptions: { show: { eventPreset: ['custom'] } },
				type: 'multiOptions',
				required: true,
				default: [],
				options: catalog
					.map(({ value, label }) => ({ value, name: label }))
					.sort((a, b): number => a.name.localeCompare(b.name)),
			},
		],
	};
	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const state = stateFor(this);
				if (!state.subscriptionId) return false;
				if (
					state.configuration !==
						JSON.stringify([
							this.getNodeWebhookUrl('default'),
							selectedEvents(this),
						]) ||
					!state.token
				) {
					await remove(this, state);
					return false;
				}
				try {
					const response = await posttuRequest(this, {
						method: 'GET',
						url: base + '/' + encodeURIComponent(String(state.subscriptionId)),
						json: true,
					});
					if (
						!isObject(response.data) ||
						typeof response.data.disabled !== 'boolean' ||
						!Array.isArray(response.data.events)
					)
						throw new NodeOperationError(
							this.getNode(),
							'Invalid Posttu subscription. Verify it before retrying.',
						);
					if (
						response.data.disabled === false &&
						JSON.stringify(response.data.events.slice().sort()) ===
							JSON.stringify(selectedEvents(this).slice().sort())
					)
						return true;
					await remove(this, state);
				} catch (error) {
					if (!(isPosttuFailure(error) && error.details.status === 404))
						throw new NodeOperationError(
							this.getNode(),
							error instanceof Error ? error : String(error),
						);
				}
				return false;
			},
			async create(this: IHookFunctions): Promise<boolean> {
				const url = this.getNodeWebhookUrl('default');
				const events = selectedEvents(this);
				if (
					!url?.startsWith('https://') ||
					!Array.isArray(events) ||
					!events.length
				)
					throw new NodeOperationError(
						this.getNode(),
						'Select events and configure a public HTTPS webhook URL',
					);
				const state = stateFor(this);
				const { data } = await posttuRequest(this, {
					method: 'POST',
					url: base,
					json: true,
					body: {
						url,
						events,
						description: 'n8n workflow',
						deliveryToken: true,
					},
				});
				if (
					!isObject(data) ||
					typeof data.id !== 'string' ||
					!data.id ||
					typeof data.deliveryToken !== 'string' ||
					!data.deliveryToken
				)
					throw new NodeOperationError(
						this.getNode(),
						'Missing Posttu subscription credentials',
					);
				state.subscriptionId = data.id;
				state.token = data.deliveryToken;
				state.configuration = JSON.stringify([url, events]);
				return true;
			},
			async delete(this: IHookFunctions): Promise<boolean> {
				await remove(this, stateFor(this));
				return true;
			},
		},
	};
	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const state = stateFor(this);
		const headers = this.getHeaderData();
		const event = this.getBodyData();
		const selected = selectedEvents(this);
		const deliveryId = headers['svix-id'] ?? headers['webhook-id'];
		const raw = String(event.event ?? event.type);
		const type = Object.hasOwn(aliases, raw)
			? aliases[raw as keyof typeof aliases]
			: raw;
		if (
			typeof deliveryId !== 'string' ||
			!deliveryId.trim() ||
			!state.token ||
			headers['x-posttu-token'] !== state.token ||
			!Array.isArray(selected) ||
			!selected.includes(type)
		)
			return {};
		return {
			workflowData: [
				[
					{
						json: {
							...event,
							type,
							payload: event.payload ?? event.data,
							...(inboxFields({ ...event, type }) as IDataObject),
							deliveryId,
						},
					},
				],
			],
		};
	}
}
