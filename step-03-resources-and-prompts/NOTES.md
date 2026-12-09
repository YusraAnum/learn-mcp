LIVE_MCP_URL_PLACEHOLDER: replace this line with your deployed https://<your-worker>.workers.dev/mcp URL

# Step 03 notes: resources and prompts

## Which MCP primitive each feature is, and why

| Feature | Primitive | Who decides to use it | Why |
| --- | --- | --- | --- |
| `list_notes`, `get_note`, `create_note`, `delete_note` | Tools | The model | They run actions or return data the model asks for by its own judgment, and `create_note` and `delete_note` change data. |
| `note://{id}` (one entry per note) | Resource template | The host or the user | Each note has a stable address that a person can attach to a chat. |
| `summarize_notes` (optional `tag`) | Prompt | The user picks it | It is a reusable starting message with an argument. The model does not call it on its own. |

## Why MCP prompts are rarely used today

A prompt only helps when a person picks it from a menu in the chat app, and support for that menu differs from client to client, so the same server may show its prompts in one app and hide them in another. A prompt also holds one fixed procedure with a few arguments, so every change to the procedure means editing server code. Skills (step 10) cover the same need as a plain file the model reads when a task matches it, which is why the spec still lists prompts but teams reach for skills first.

## How a skill served over MCP (step 10) differs

- **Who picks it:** a prompt is picked by the person. A skill is picked by the model, from the skill's name and description, when the task matches.
- **When it loads:** a prompt's text is sent when the person runs it. A skill's instructions load only when the model needs them, so a long procedure does not sit in every chat.
- **Why it travels better:** a skill is content the model reads, served as a resource, so any client that can read resources can use it. A prompt depends on each client drawing a menu for it.

## Suggested moves

- **`summarize_notes` should become a skill in step 10.** Its text is a procedure (list, read each body, summarize, respect the tag), and a skill would let the model load it on a request like "what happened this week in my notes" without the person opening a menu.
- **The tools and resources are right where they are.** Reading a note's text belongs in a resource, and the listing and writing actions belong in tools.
- **The list-changed notifications do not reach clients yet.** `create_note` and `delete_note` call `server.sendResourceListChanged()`, but nothing listens for it. See the check below. The fix needs a subscription stream, which this server does not have yet.

## List-changed notifications check

`create_note` and `delete_note` still call `server.sendResourceListChanged()` (see `src/index.ts`). To test whether a client receives it, I opened a `subscriptions/listen` stream and created a note while it was open.

Open the stream (keep this running in its own terminal):

```bash
curl -N -X POST http://127.0.0.1:8789/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":10,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true}}}'
```

Create a note from a second terminal:

```bash
curl -s -X POST http://127.0.0.1:8789/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Listen test","body":"x"}}}'
```

**Result:** the listen stream returned `{"jsonrpc":"2.0","id":10,"error":{"code":-32601,"message":"Method not found"}}`, and nothing arrived after the note was created. A GET to `/mcp` for a standalone stream returns HTTP 405. This server does not serve `subscriptions/listen` with the `agents` version pinned here (0.35.0), so the list-changed calls have no receiver.

## Reflection

1. What I learned: I learned the difference between MCP Tools, Resources, and Prompts, and how they help AI applications access and use information.

2. What was challenging: 2. What was challenging: I faced difficulties setting up the MCP Inspector and testing list-changed notifications. I fixed the folder-path issue and successfully started my local server. However, the notification test returned a "Method not found" error, which I documented for further investigation.

3. What I want to learn next: In Step 04, I want to learn MCP Authentication, understand how secure access works, and learn how to protect my MCP server.

## Practice Quiz Answer 

1 D, 2 A, 3 B, 4 C, 5 D, 6 A, 7 B, 8 C, 9 D , 10 B.