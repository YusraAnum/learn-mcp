// The events queue's consumer. Nobody is signed in here.
//
//   event         -> who in this company, right now, subscribed to it? One
//                    message for each, so a slow receiver delays only itself.
//   subscription  -> send that subscription what it hasn't had yet, oldest first.
//   member_removed-> end that person's subscriptions and say so.
//
// A subscription remembers its place in the company's list of events. A message
// only says "look again": if it arrives twice, or late, or never, the place
// decides what is sent. That is how a duplicate delivers nothing, and how a
// receiver that was down catches up.
import { listMemberIds } from "../auth/members";
import { forTenant } from "../db";
import { userState } from "../state";
import type { Subscription } from "../state/user-state";
import { inSpan, whose } from "../observability/spans";
import { resumeTenant, routeForRecords } from "../tenant/context";
import type { TenantEnvelope } from "../tenant/names";
import type { EventName } from "./definitions";
import { eventMessageSchema, sendMessages, type EventMessage } from "./messages";
import { eventsAfter, findEvent, type StoredEvent } from "./outbox";
import { cursorOf, FORBIDDEN } from "./protocol";
import { deliverEvent, deliverTerminated } from "./webhook";

export const MAX_TRIES = 5; // the first one and maxRetries in cloudflare.config.ts
/** One message sends at most this many events, then asks for another turn. */
export const EVENTS_PER_MESSAGE = 5;
// 30 s, 1 min, 2 min, 4 min: about 8 minutes in all, as the extension advises.
const retryDelaySeconds = (attempts: number) => 30 * 2 ** (attempts - 1);

/** Not an error to look into: this message should come back later. */
class ComeBackLater extends Error {
  constructor(readonly delaySeconds?: number) {
    super("later");
  }
}

export async function consumeEvents(batch: MessageBatch): Promise<void> {
  for (const message of batch.messages) {
    const parsed = eventMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      console.error(JSON.stringify({ event: "event_message_invalid", id: message.id }));
      message.ack();
      continue;
    }
    try {
      await inSpan("queue handle event", { ...whose(parsed.data.tenant), "app.kind": parsed.data.kind, "queue.attempt": message.attempts }, () => handle(parsed.data, message.attempts >= MAX_TRIES));
      message.ack();
    } catch (error) {
      if (!(error instanceof ComeBackLater)) {
        const { name, code } = error as { name?: string; code?: string };
        console.error(JSON.stringify({ event: "event_retry", ...about(parsed.data), attempt: message.attempts, error: name, code }));
      }
      const delaySeconds = (error instanceof ComeBackLater ? error.delaySeconds : undefined) ?? retryDelaySeconds(message.attempts);
      message.retry({ delaySeconds });
    }
  }
}

const about = ({ kind, tenant }: EventMessage) => ({ kind, org: tenant.orgId, requestId: tenant.requestId });

function handle(message: EventMessage, lastTry: boolean): Promise<void> {
  switch (message.kind) {
    case "event":
      return fanOut(message.tenant, message.eventId);
    case "subscription":
      return catchUp(message.tenant, message.subscriptionId, lastTry);
    case "member_removed":
      return endIfRemoved(message.tenant);
  }
}

/** Finds the subscribers. It acts for nobody: it sends no data, only one message per subscription. */
async function fanOut(envelope: TenantEnvelope, eventId: string): Promise<void> {
  const event = await forTenant(await routeForRecords(envelope), (db) => findEvent(db, envelope.orgId, eventId));
  if (!event) {
    console.error(JSON.stringify({ event: "event_unknown", org: envelope.orgId, requestId: envelope.requestId }));
    return;
  }
  // Only people who are members now are even asked.
  const members = await listMemberIds(envelope.orgId);
  const wanted = { name: event.name, position: event.position, total: Number(event.data.total) };
  const messages: EventMessage[] = [];
  for (let i = 0; i < members.length; i += 20) {
    const found = await Promise.all(
      members.slice(i, i + 20).map(async (userId) => {
        const subscriber = { orgId: envelope.orgId, userId, requestId: envelope.requestId };
        return (await userState(subscriber).waitingFor(wanted)).map((subscriptionId): EventMessage => ({ kind: "subscription", tenant: subscriber, subscriptionId }));
      }),
    );
    messages.push(...found.flat());
  }
  await sendMessages(messages);
  console.log(JSON.stringify({ event: "event_fan_out", org: envelope.orgId, requestId: envelope.requestId, name: event.name, subscriptions: messages.length }));
}

/** Sends one subscription the events it is waiting for. */
async function catchUp(envelope: TenantEnvelope, id: string, lastTry: boolean): Promise<void> {
  const state = userState(envelope);
  const claim = await state.claimSubscription(id);
  if (claim.status === "gone") return; // expired, or unsubscribed
  if (claim.status === "busy") throw new ComeBackLater(15); // another message is sending; look again when it is done
  const { token } = claim;
  let subscription: Subscription | null = claim.subscription;
  try {
    for (let sent = 0; subscription; sent++) {
      // Before EVERY event: the person may have been removed since the last one.
      const tenant = await resumeTenant(envelope);
      if (!tenant) return await endIfRemoved(envelope);
      const { name, filter, position } = subscription;
      const [next] = await forTenant(tenant, (db) => eventsAfter(db, tenant.orgId, name, filter, position, 1));
      if (!next) return;
      if (sent === EVENTS_PER_MESSAGE) return await sendMessages([{ kind: "subscription", tenant: envelope, subscriptionId: id }]);

      const threshold = thresholdOf(next);
      if (alreadyTold(subscription, threshold)) {
        subscription = await state.finishEvent(id, token, { position: next.position, threshold }, null, false);
        continue;
      }
      const result = await deliverEvent(subscription, next, cursorOf(next.position));
      console.log(JSON.stringify({ event: "event_delivery", org: envelope.orgId, requestId: envelope.requestId, subscription: id, eventId: next.eventId, result: result.ok ? "delivered" : result.error }));
      if (result.ok) {
        subscription = await state.finishEvent(id, token, { position: next.position, threshold }, null);
      } else if (result.final || (lastTry && result.error === "http_4xx")) {
        // The receiver refuses this event, so it must not hold up the ones after it.
        subscription = await state.finishEvent(id, token, { position: next.position, threshold }, result.error);
      } else {
        // The receiver is down. After the last try the event keeps its place, and
        // goes out with the next event or when the client refreshes.
        await state.recordFailure(id, token, result.error, !lastTry);
        if (lastTry) return;
        throw new ComeBackLater();
      }
    }
  } finally {
    await state.releaseSubscription(id, token);
  }
}

const thresholdOf = (event: StoredEvent) =>
  event.name === ("sales.threshold_reached" satisfies EventName) ? { month: String(event.data.month), threshold: Number(event.data.threshold) } : null;

/** The same month's target, lowered after it was passed, is not news to someone who has been told. */
function alreadyTold({ lastThreshold }: Subscription, now: { month: string; threshold: number } | null): boolean {
  return now !== null && lastThreshold !== null && lastThreshold.month === now.month && now.threshold <= lastThreshold.threshold;
}

/** Ends every subscription of someone who is no longer a member, and tells each receiver once. */
async function endIfRemoved(envelope: TenantEnvelope): Promise<void> {
  if (await resumeTenant(envelope)) return; // still a member, or added back
  const ended = await userState(envelope).removeAllSubscriptions();
  await Promise.all(ended.map((subscription) => deliverTerminated(subscription, { code: FORBIDDEN, message: "This person is no longer a member of the company." })));
  console.log(JSON.stringify({ event: "subscriptions_ended", org: envelope.orgId, requestId: envelope.requestId, subscriptions: ended.length }));
}
