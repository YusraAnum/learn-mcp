# Step 15 notes: Event-driven MCP with Events

Live server: https://learn-mcp-step-15.learn-mcp-2.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 1.8 · total 1.8 (from the timestamps of the build chat)

## Setup

Copied from step 14 on 2026-12-27, then renamed to `learn-mcp-step-15`. One new table, `events` (`0015_events.sql`), and one new queue, `learn-mcp-step-15-events`.

- Its own `step-15` branch in the shared Neon project, D1 `learn-mcp-step-15-auth`, KV `learn-mcp-step-15-settings`, three queues, two Hyperdrive configs (caching off) and the Workflow `learn-mcp-step-15-sales-report`.
- The enterprise database is in a new Neon project, `stockroom-enterprise-2`, because the old one, `stockroom-enterprise`, has reached the free plan's 10 branches. Nothing was deleted there, so the earlier steps still work. The new database starts empty and got all 15 migrations.
- In the new shared branch only, I removed one `tenants` row copied from step 14, because that company doesn't exist in this step.
- After this step, all 10 Hyperdrive configs of the free plan are in use.

## Client support (checked 2026-12-27)

From the [official support table](https://modelcontextprotocol.io/extensions/client-matrix) and each company's own docs. Events is a Beta extension.

| Client | Events | What this server gives it |
| --- | --- | --- |
| Claude on the web and Claude Desktop | not supported | `list_recent_events` |
| Claude Code in a terminal | poll and push, public beta, behind a setting | `events/poll` |
| ChatGPT | webhook, for chats that run in the cloud | `events/subscribe` |

What I saw on 2026-12-27:

- **Claude (Desktop app, Code tab):** no subscriptions, as the table says. `list_recent_events` showed both events (`claude.png`).
- **ChatGPT (web):** after "Refresh tools", the server's log shows that ChatGPT asked for `server/discover`, `tools/list` and `events/list`. But the plugin page showed no events, and in a new chat it said that it had no way to subscribe (`chatgpt-no-subscription.png`). The server's stored log has no `events/subscribe`, and shows 0 subscriptions when Bob's order was saved. I don't know the reason: OpenAI says that Events works only in eligible chats, and doesn't show why one isn't.
- So a webhook delivery is proven by the tests, not in a live client. In both apps the events were read with `list_recent_events`.

## The two events

| Event | When | What it carries |
| --- | --- | --- |
| `order.created` | `create_order` or `submit_draft` saved an order | order number, total, customer name |
| `sales.threshold_reached` | a month's sales passed the company's monthly sales target | month, total, threshold |

- The threshold is the `monthlySalesTarget` an admin sets with `update_company_playbook`. No target, no event.
- An import sends no `order.created`: 500 old orders would be 500 messages. It can still pass the target.
- Only this month and the last one are watched. Each month and target is reported once.
- No email address, no order lines: the model gets those from the usual tools, which check who is asking.

## How an event travels

1. The order and its event are saved in one transaction (the outbox). A rolled-back order has no event.
2. The user gets the answer. After it, the event's ID goes on the queue.
3. The consumer asks each current member's `UserState` object who subscribed, and puts one message per subscription on the queue.
4. Each subscription is sent what it hasn't had yet, in order. Membership is checked again before every delivery.

**If the queue is down:** before saving, the user's object sets a reminder for one minute later. If the event didn't get out, its alarm sends it.

**Duplicates:** every event has an ID (`evt_...`) that stays the same on every try. Each subscription also remembers its place in the company's list of events, so the same message twice sends nothing new.

## Where subscriptions live, and the trade-off

| | One object per user (chosen) | One object per company |
| --- | --- | --- |
| Fan-out | every member's object is asked for every event | one place to look |
| Isolation | a person's addresses and keys are in their own object | everyone's are together |
| Load | spread out | every order of the company goes through one object |
| Someone leaves | their object is emptied, nobody else's is touched | must be picked out of a shared list |

I chose one per user because the companies are small and the signing keys are secrets. The members are read from the database at that moment, so a removed person isn't even asked. A company with thousands of members would need the other design.

The last target reported is kept with each subscription, so lowering a target that was already passed is not reported again.

## Webhook safety

- https only, standard port, a public host name, never an IP address, never this server.
- The name is looked up before every request and refused if any of its addresses is private or local.
- No redirects, 5 seconds at most, and the receiver's answer is never repeated to anyone.
- A new address must first repeat a random word, so nobody can point our events at a stranger.
- Every message is signed (Standard Webhooks). The key stays in the user's object: not in a log, not on the queue.
- 5 tries over about 8 minutes. After that the event waits for the next event or a refresh.

## An example flow: from an event to a chart and a report

The skill `sales-event-response` tells the model what to do:

1. `sales.threshold_reached` arrives (or `list_recent_events` shows it).
2. The model says it in one sentence and calls `get_sales_summary` for that month: the chart appears.
3. It asks whether the user wants a full report. Only after a yes it calls `generate_sales_report`, the background task from step 14.

An event never gives permission to change anything.

## How to trigger each event and see it arrive

| Event | Say this | Then this |
| --- | --- | --- |
| `order.created` | "Create an order for [a customer]: 2 Arabica Coffee Beans 1kg" | "Any new events?" |
| `sales.threshold_reached` | "How much did we sell this month?", then "Set our monthly sales target to [a little more than that]", then one more order | "Did we reach our target?" |

## Where the two documents disagree

- The extension's page says a message ID must not come from the event ID. OpenAI's page says both must be the same. Ours are the same, because our event IDs are random and made by this server, which is the danger the first rule is about.
- The error code for a bad callback address is -32027 in the extension and -32015 in OpenAI's page. I used the extension's.
- Ending a subscription that doesn't exist: the extension wants a "not found" error, OpenAI a normal answer. I used the extension's.
- OpenAI looks for `events` directly in the capabilities, the extension for its name under `extensions`. The server sends both.

## Limits

- No push (`events/stream`). Clients that can use push can also poll.
- A subscription lasts 1 day unless the client asks for more, and never more than 7 days. Each person can have 10.
- Disconnecting the app without unsubscribing doesn't stop deliveries at once: the subscription ends when it isn't refreshed.
- Old events are never deleted yet.
- If the queue is down through every try of an import, its target event waits until the next order or import sends it. Orders have the one-minute reminder.
- The target counts the whole calendar month by order date, so sample orders dated a few days ahead count too. `create_order` refuses future dates, so real orders can't cause this.

## Tests

- 487 tests pass and the typecheck has no errors. Answers and deliveries are checked against the extension's own published schema (`test/fixtures/events-schema.json`).
- An event of one company never reaches a subscriber of another, whichever way the message, cursor or ID is changed.
- Someone removed between the order and the delivery gets no event, only the notice that the subscription is over.
- Five bugs planted on purpose: no membership check before a delivery, a subscription that forgets its place, private addresses allowed, an event marked as sent before it was, and a month added up without the lock. The first four were caught at once. The fifth wasn't, so I added a test for it (two imports at the same moment), and now it is.

## Live results (2026-12-27)

| Test | Result |
| --- | --- |
| Alice (Claude): target 3,700, then an order of 200.00 | one `order.created`, and one `sales.threshold_reached` with a total of 3,808.85 |
| "Did we reach our target?" | the skill ran: a chart, then an offer of a full report. Nothing started by itself |
| Bob (ChatGPT): an order of 100.00 in his own company, on the enterprise database | one `order.created` |
| Bob lists events after Alice's event ID | only his own order; no 200.00 and no 3,808.85 |
| Alice lists events after Bob's event ID | only her own two events |
| ChatGPT subscribes to `order.created` | not possible in this account (see Client support) |
| No token, or a false one | 401 |

Screenshots: `claude.png` (the order and both events), `claude-target.png` (the answer about the target), `chatgpt.png` (Bob's event, and Alice's not found), `chatgpt-order.png`, `chatgpt-no-subscription.png`.

## Practice

Practice: 1 C, 2 C, 3 D, 4 A, 5 D, 6 B, 7 D, 8 D, 9 D, 10 C, 11 B, 12 A, 13 D, 14 B, 15 B

Project defence: (video link to be added; step 15 ends a milestone)

## Reflection

**What I learned:**
I learned how MCP Events help a server notify clients about important business activities without waiting for them to ask. I also understood how subscriptions, queues, event IDs, and webhooks work together. One important lesson was that events should carry only useful information and must never be allowed to trigger actions on their own.

**What was hard and how I got past it:**
The most challenging part was understanding how event delivery works across different clients, especially when some clients do not support subscriptions. I also found tenant isolation and duplicate delivery handling interesting. I went through the test results and live examples to understand how these problems were handled.

**What I will learn next on my own:**
I want to explore MCP security, webhook protection, and event-driven systems further. I also want to understand how different AI clients handle events and how these features can make real-world applications more reliable.
