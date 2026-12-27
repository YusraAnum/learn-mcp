// The only code that sends anything to an address a client gave us. That is
// risky in two ways: the address could point inside a private network (server-
// side request forgery), or at someone who never asked for it. So every
// request, the first check and each delivery, goes through post(), which:
// - accepts https on the standard port only, to a public name, never an IP;
// - looks the name up again each time and refuses it if ANY of its addresses
//   is private, local or reserved;
// - follows no redirect, waits at most 5 seconds, and never repeats what the
//   receiver answered: only a category such as "http_5xx" leaves this file.
//
// What is left: Workers can't connect to the exact address we looked up, so a
// name could change between the check and the request. Cloudflare's fetch()
// doesn't reach private networks either, so that gap has a second lock.
import { env } from "cloudflare:workers";
import type { DeliveryError, Subscription } from "../state/user-state";

const TIMEOUT_MS = 5_000;
const MAX_ANSWER_BYTES = 4_096;
const LOOKUP = "https://cloudflare-dns.com/dns-query";

// --- The address -----------------------------------------------------------------

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|test|invalid|example|onion|arpa)$/;

/** Why we won't send to this URL, or null if its form is fine. The name's addresses are checked by isPublicHost(). */
export function callbackUrlProblem(value: string): string | null {
  if (!URL.canParse(value)) return "delivery.url is not a valid URL.";
  const url = new URL(value);
  if (url.protocol !== "https:") return "delivery.url must start with https://.";
  if (url.username || url.password) return "delivery.url must not contain a user name or password.";
  if (url.port !== "") return "delivery.url must use the standard https port.";
  // URL has already turned forms such as 0x7f.1 or 2130706433 into 127.0.0.1.
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host)) return "delivery.url must use a host name, not an IP address.";
  if (!host.includes(".") || LOCAL_NAMES.test(host)) return "delivery.url must use a public host name.";
  if (host === new URL((env as { BETTER_AUTH_URL: string }).BETTER_AUTH_URL).hostname) return "delivery.url must not be this server.";
  return null;
}

// Reserved IPv4 blocks (the IANA special-purpose registry) and multicast: [first address, prefix length].
const RESERVED_V4: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
const v4Number = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);

/** True only for an address on the public internet. Anything we can't read is not public. */
export function isPublicAddress(ip: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    if (ip.split(".").some((part) => Number(part) > 255)) return false;
    return !RESERVED_V4.some(([start, bits]) => Math.floor(v4Number(ip) / 2 ** (32 - bits)) === Math.floor(v4Number(start) / 2 ** (32 - bits)));
  }
  if (!ip.includes(":") || !URL.canParse(`http://[${ip}]/`)) return false;
  // The URL parser writes every IPv6 address in one short form.
  const [first, second] = new URL(`http://[${ip}]/`).hostname.slice(1, -1).split(":").map((part) => parseInt(part || "0", 16));
  // Public IPv6 is 2000::/3. That leaves out ::1, fc00::/7, fe80::/10 and IPv4 addresses in disguise (::ffff:10.0.0.1).
  if (first < 0x2000 || first > 0x3fff) return false;
  if (first === 0x2001 && (second < 0x200 || second === 0xdb8)) return false; // protocol use, Teredo, documentation
  return first !== 0x2002 && !(first === 0x3fff && second < 0x1000); // 6to4 can hide a private IPv4; documentation
}

/** Looks a name up, and says whether every one of its addresses is public. */
async function isPublicHost(host: string): Promise<boolean> {
  const lookUp = async (type: "A" | "AAAA", code: number) => {
    const res = await fetch(`${LOOKUP}?name=${encodeURIComponent(host)}&type=${type}`, { headers: { Accept: "application/dns-json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error("The name could not be looked up.");
    const { Answer = [] } = await res.json<{ Answer?: { type: number; data: string }[] }>();
    return Answer.filter((answer) => answer.type === code).map((answer) => answer.data); // leaves out CNAME lines
  };
  const addresses = (await Promise.all([lookUp("A", 1), lookUp("AAAA", 28)])).flat();
  return addresses.length > 0 && addresses.every(isPublicAddress);
}

// --- The signature (Standard Webhooks) ----------------------------------------------

export const SECRET = /^whsec_[A-Za-z0-9+/]{32,86}={0,2}$/;

/** The key inside a secret, or null if it isn't 24 to 64 bytes of base64. */
export function secretKey(secret: string): Uint8Array<ArrayBuffer> | null {
  if (!SECRET.test(secret)) return null;
  try {
    const key = Uint8Array.from(atob(secret.slice("whsec_".length)), (char) => char.charCodeAt(0));
    return key.length >= 24 && key.length <= 64 ? key : null;
  } catch {
    return null;
  }
}

export async function sign(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const bytes = secretKey(secret);
  if (!bytes) throw new Error("Not a valid signing secret.");
  const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(signature)))}`;
}

// --- Sending ------------------------------------------------------------------------

/** What sending needs to know about a subscription. */
export type Receiver = Pick<Subscription, "id" | "url" | "secret" | "previousSecret">;
/** `final`: this answer means "don't send it again". */
export type Sent = { ok: true; answer: string } | { ok: false; error: DeliveryError; final: boolean };

async function post(to: Receiver, messageId: string, content: Record<string, unknown>, readAnswer = false): Promise<Sent> {
  const refused: Sent = { ok: false, error: "connection_refused", final: false };
  if (callbackUrlProblem(to.url)) return refused;
  try {
    if (!(await isPublicHost(new URL(to.url).hostname))) return refused;
    const body = JSON.stringify(content); // written once: the signature covers these exact bytes
    const timestamp = Math.floor(Date.now() / 1000);
    const secrets = [to.secret, ...(to.previousSecret && to.previousSecret.until > Date.now() ? [to.previousSecret.secret] : [])];
    const signatures = await Promise.all(secrets.map((secret) => sign(secret, messageId, timestamp, body)));
    const res = await fetch(to.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "webhook-id": messageId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signatures.join(" "),
        "X-MCP-Subscription-Id": to.id,
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const answer = readAnswer && res.ok ? await readShort(res) : "";
    if (!readAnswer || !res.ok) await res.body?.cancel();
    if (res.ok) return { ok: true, answer };
    // 410: "I don't want this one". 413: too large. Neither changes by asking again.
    // A redirect counts as a wrong answer from the receiver too.
    return { ok: false, error: res.status >= 500 ? "http_5xx" : "http_4xx", final: res.status === 410 || res.status === 413 };
  } catch (error) {
    return { ok: false, error: (error as Error).name === "TimeoutError" ? "timeout" : "connection_refused", final: false };
  }
}

/** At most 4 KB: a receiver must not be able to fill our memory. */
async function readShort(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  for (let size = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel();
      return "";
    }
    text += decoder.decode(value, { stream: true });
  }
}

const controlId = (type: string) => `msg_${type}_${crypto.randomUUID().replaceAll("-", "")}`;

/**
 * Asks the address to repeat a random word. Only someone who controls it and
 * expects us can do that, so nobody can point our events at a stranger.
 */
export async function verifyReceiver(to: Receiver): Promise<DeliveryError | null> {
  const challenge = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  const sent = await post(to, controlId("verification"), { type: "verification", challenge }, true);
  if (!sent.ok) return sent.error;
  let echoed: unknown;
  try {
    echoed = (JSON.parse(sent.answer) as { challenge?: unknown } | null)?.challenge;
  } catch {
    // Not JSON: not an echo.
  }
  return typeof echoed === "string" && sameText(echoed, challenge) ? null : "challenge_failed";
}

/** Takes the same time wherever the first difference is. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

/**
 * Sends one event. Its ID is also the message's ID, so every try of it carries
 * the same one and the receiver can drop a copy. ChatGPT requires them to be
 * equal. The extension warns against IDs taken from somewhere else; ours are
 * random and made here, so nothing foreign ends up in a header.
 */
export function deliverEvent(to: Receiver, event: { eventId: string; name: string; timestamp: string; data: Record<string, unknown> }, cursor: string): Promise<Sent> {
  const { eventId, name, timestamp, data } = event;
  return post(to, eventId, { eventId, name, timestamp, data, cursor });
}

/** Tells the receiver that its subscription is over. Tried once. */
export function deliverTerminated(to: Receiver, error: { code: number; message: string }): Promise<Sent> {
  return post(to, controlId("terminated"), { type: "terminated", error });
}
