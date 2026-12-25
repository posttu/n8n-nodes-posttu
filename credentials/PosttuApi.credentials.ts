import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class PosttuApi implements ICredentialType {
	icon = {
		light: 'file:../nodes/Posttu/posttu.svg',
		dark: 'file:../nodes/Posttu/posttu.dark.svg',
	} as const;
	name = 'posttuApi';
	displayName = 'Posttu API';
	documentationUrl = 'https://docs.posttu.com/authentication';
	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
		},
	];
	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: { Authorization: '=Bearer {{$credentials.apiKey.trim()}}' },
		},
	};
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://posttu.com/api/v1',
			url: '/posts',
			method: 'POST',
			body: { limit: 1 },
			json: true,
		},
	};
}
