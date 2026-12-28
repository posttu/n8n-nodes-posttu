# Posttu for n8n

Use **Posttu** to publish posts, reply to customers, manage broadcasts and track results. Use **Posttu Trigger** to start a workflow when something happens in your workspace.

## Connect your workspace

1. Open **Settings → Community nodes → Install** in self-hosted n8n and enter `@posttu/n8n-nodes-posttu`. The version available in n8n Cloud may differ during rollout.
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

## Respond to customers

1. Choose **New Direct Message**, **New Comment Instant** or **New Mention**. For existing items use **Inbox → Get Many** and select the item type. Grant `inbox:read` for inbox queries and `channels:read` for channel selection.
2. For a direct message, map the channel, platform and `chatId`. **Get Message History** also needs the connected account’s `platformId` from the channel list. Review the thread before using **Send Direct Message**.
3. For a comment, map the original channel and platform with the comment’s `inboxItemId` into **Reply to Comment**. **Create Comment** instead needs the social network’s external post ID and starts a new top-level comment.
4. Grant `inbox:write` for replies and moderation. Check success before marking an item read, changing priority or archiving it. A mention may have no reply target.

Testing sends real messages and public comments. Use an account you control. Deduplicate webhook deliveries by `deliveryId`. Use a unique idempotency key for each message, comment, reply, post update or reschedule. Combine a stable source event ID with the step name and target ID. Reuse that key only for an identical retry. If the platform accepted a comment but the inbox did not sync, check the returned comment ID in Posttu and do not resend it.

## Reuse media

**List Media** and **Find Media** require `posts:read`. Filter by file name, tag, alt text, file type or folder. **Upload Media** requires `posts:write` and a file, file name and MIME type. Supply the name of the incoming binary field, usually `data`. Lists return one item per row. Use the last row’s `nextCursor` once per page. If the upload is still processing, delay and check **Get Media Status** until `LIVE`. Stop on failure or after a bounded number of attempts. Map the media ID into the next action.

If a file transferred but confirmation failed, save the returned `mediaId`. After any indicated wait, check **Get Media Status**. If the upload still needs finalization, enter that ID in **Upload Media → Resume Media ID**. This skips the binary transfer. Clear the field before uploading a new file.

## Manage broadcasts

Use **Schedule Broadcast** or **Send Broadcast** with one sending account. Supply conversation IDs on X, Bluesky or Mastodon, or creator list IDs on OnlyFans, Fansly or Fanvue. Use explicit recipients and review any exclusions. A test can reach the selected audience.

Use `inbox:write` for changes and `inbox:read` for **List Broadcasts** and **Get Broadcast Progress**. Save the campaign and job IDs. Check `success`, `partial` and individual results before continuing. Choose the job or the whole campaign when editing, canceling or resuming. Resuming a canceled job can deliver messages immediately.

## Plan and report

Use `posts:write` for edits, rescheduling and bulk posts. Check bulk progress with `posts:read`. Add only the permissions your flow uses.

## Upgrading from 0.2.0 to 0.3.0

Remove **Approve Posts** and **Reject Posts** from existing workflows. A signed-in reviewer must make these decisions in Posttu. To continue a workflow after a decision, use **Posttu Trigger** with **Post Publish Approved** or **Post Publish Rejected**.

Replace **Retry Failed Recipients** with **Get Broadcast Progress** to inspect results. Review failures in Posttu before retrying. Workflows that still reference a removed action stop at that step before sending a request unless you configure error handling.

| Feature | Permissions |
| --- | --- |
| Calendar and channel analytics | `calendar:read`, `analytics:read` |
| Profile overview | `profile:read` |
| List or change tags | `tags:read`, `tags:write` |
| Listening analytics or keyword changes | `inbox:read`, `inbox:write` |
| Inspect workflows, runs and automations or preview an automation | `workflows:read` |

Enabling keyword collection can incur charges. A preview checks a sample event without activating an automation.

[Posttu support](mailto:support@posttu.com)

### Handling partial results and failures

The node checks the HTTP status and the top-level Posttu response. It does not follow redirects or automatically repeat a failed write. Leave **Retry On Fail** off for publishing and delivery actions. When a write is unconfirmed, check the post, conversation or upload group in Posttu before submitting anything again.

With **Continue On Fail**, branch on `success === false`. The error item stays paired to its input. Depending on the response it includes `status`, `code`, `requestId`, `retryable`, `retryAfterSeconds`, `partial`, `action`, `postIds`, `messageIds`, `commentId`, `accepted`, `localSuccess`, `mediaId`, `bulkUploadGroupId`, `receipts` and ordered `outcomes`. A retry delay is a minimum wait. It never overrides `retryable: false` or `action: "reconcile"`. Provider error bodies and credentials are excluded.

For lists, `partial: true` means some data was unavailable. Inspect `warnings` and follow `nextCursor` when `hasMore` is true. An empty page with a continuation or partial warning returns one metadata item with `count: 0` and `items: []`. A complete empty list still returns no items.
