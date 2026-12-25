# Posttu for n8n

Use **Posttu** to turn workflow data into social posts and read your channels, posts and inbox. Use **Posttu Trigger** to start a workflow when something happens in your workspace.

## Connect your workspace

1. Once the npm package is published, open **Settings → Community nodes → Install** in self-hosted n8n and enter `@posttu/n8n-nodes-posttu`. Availability in n8n Cloud depends on verification.
2. In Posttu, open **Settings → API Keys** and [create a workspace key](https://docs.posttu.com/authentication). Include `posts:read` for the connection test, even if your workspace has no posts.
3. Add a **Posttu API** credential in n8n. Paste the key into **API Key** without the `Bearer` prefix.

| To use | Add these permissions |
| --- | --- |
| Channel list and channel picker | `channels:read` |
| Drafts, scheduling, queueing and immediate publishing | `posts:write` |
| Inbox items | `inbox:read` |
| Posttu Trigger | `webhooks:read`, `webhooks:write` |

## Create a draft from a form

1. Add a **Form Trigger** with a text field named `caption`.
2. Connect **Posttu** and select **Post → Create Draft**. Choose a text-capable account under **Channel Name or ID**.
3. Set **Text** to the expression `{{ $json.caption }}`. Submit the test form once and check the draft in Posttu.
4. To read the saved post, add **Post → Get** and set **Post ID** to `{{ $json.id }}`.

Each input item creates a separate post. Under **Additional Fields**, you can add a title, first comment or comma-separated IDs of media already uploaded to Posttu.

## Choose when to publish

- **Post → Schedule** takes a future **Publish At** value. Use `{{ $now.plus({ hours: 2 }).toISO() }}` for two hours after the workflow runs.
- **Post → Queue** uses the channel’s next configured slot.
- **Post → Publish Now** requests immediate publication, including during a test run.

## Read workspace data

**Post → Get Many** returns up to 100 posts, latest scheduled time first. Each post becomes one n8n item. An empty result sends no items to the next node. **Channel → Get Many** lists connected accounts and their IDs. **Inbox → Get Many** retrieves comments, mentions, messages or reviews.

## Get notified when publishing fails

Add **Posttu Trigger**, select **Post Publish Failed** under **Events**, and connect your notification node. You can select multiple events. Your n8n instance needs a public HTTPS webhook URL. Activating the workflow registers the subscription automatically. Deactivating it removes the subscription.

Use `deliveryId` to avoid sending the same alert twice. If a post action times out, check the Posttu calendar before retrying.

[Posttu support](mailto:support@posttu.com)
