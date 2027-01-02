// Asking the user before something that can't easily be undone.
//
// The server keeps nothing between the two calls. It seals what it asked with
// CONFIRMATION_KEY and gives the seal to the client, which must send it back:
//
//   an app that shows forms   -> input_required: the user types a word, and
//                                the client repeats the call with requestState
//   any other app             -> a card with the question and a button. The
//                                card holds a token, and sends it back with the
//                                same call when the user taps
//
// The model never gets the token: it is in the result's _meta, which is for the
// app and its screens. What the model heard and what the person agreed to are
// not the same thing (NOTES.md, decision 24). An app that shows neither forms
// nor screens can therefore read, but not save.
import { env } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  type CallToolResult,
  type ClientCapabilities,
  type InputRequiredResult,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { userState } from "../state";
import type { TenantContext } from "../tenant/context";
import { ToolInputError } from "../tools/errors";
import type { Question } from "./question";

export const CONFIRMATION_SECONDS = 300;
/** The name of the one question a form asks. */
export const CONFIRM = "confirm";

/** Thrown to stop a tool before it does anything. It carries the question. */
export class ConfirmationNeeded extends Error {
  constructor(readonly result: CallToolResult | InputRequiredResult) {
    super("confirmation needed");
  }
}

export interface ConfirmedCall {
  tool: string;
  /** The checked input, without the token. */
  args: unknown;
  token: string | undefined;
}

/** What the client says it can do. A 2026-07-28 client says it on every request. */
function declared(ctx: ServerContext): ClientCapabilities {
  // The SDK checked these values; its type for them is empty.
  const envelope = ctx.mcpReq.envelope as { [CLIENT_CAPABILITIES_META_KEY]?: ClientCapabilities } | undefined;
  return envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? {};
}

/** An empty elicitation capability means forms. */
export function showsForms(ctx: ServerContext): boolean {
  const { elicitation } = declared(ctx);
  return elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined);
}

/**
 * Returns only if the user agreed to exactly this. `question` is built again on
 * every call, from the data as it is now, and it is part of the seal: if the
 * price changed since the user said yes, their yes is no longer valid.
 */
export async function requireConfirmation(ctx: ServerContext, tenant: TenantContext, call: ConfirmedCall, question: Question): Promise<void> {
  const route = showsForms(ctx) ? "form" : "screen";
  const codec = await sealFor(tenant, call, question, route);
  const seal = async () => codec.mint({ nonce: crypto.randomUUID() }, ctx);

  if (route === "form" && call.token !== undefined) {
    throw new ToolInputError("This app can show the user a form, so a confirmationToken isn't accepted. Nothing was changed. Call again without it.");
  }
  const sealed = route === "form" ? ctx.mcpReq.requestState<unknown>() : call.token;
  const answer = route === "form" ? ctx.mcpReq.inputResponses?.[CONFIRM] : undefined;
  if (sealed === undefined && answer === undefined) {
    throw new ConfirmationNeeded(route === "form" ? askWithForm(question, await seal()) : askOnScreen(call, question, await seal()));
  }

  const nonce = await openSeal(codec, sealed, ctx, call.tool);
  if (route === "form") {
    const form = formAnswer.safeParse(answer);
    if (!form.success) throw new ToolInputError("The user did not agree, so nothing was changed. Don't ask again unless the user does.");
    if (normal(form.data.content[CONFIRM]) !== normal(question.type)) {
      throw new ToolInputError(`The user typed something else than ${JSON.stringify(question.type)}, so nothing was changed. Ask whether they still want this.`);
    }
  }
  await useOnce(tenant, nonce, call.tool);
}

/** What is inside a seal, if it is ours, whole, in time and for exactly this. */
async function openSeal(codec: Awaited<ReturnType<typeof sealFor>>, sealed: unknown, ctx: ServerContext, tool: string): Promise<string> {
  try {
    return (await codec.verify(typeof sealed === "string" ? sealed : "", ctx)).nonce;
  } catch {
    // One message for every reason: a forger learns nothing from it.
    throw new ToolInputError(
      `This confirmation can't be used: it is missing, was changed, is older than ${CONFIRMATION_SECONDS / 60} minutes, or was given for something else (the data may have changed since). Nothing was changed. Call ${tool} again without it to ask the user again.`,
    );
  }
}

/** Used up before the work starts: two copies of one yes can't both get through. */
async function useOnce(tenant: TenantContext, nonce: string, tool: string): Promise<void> {
  if (!(await userState(tenant).useConfirmation(nonce, Date.now() + CONFIRMATION_SECONDS * 1000))) {
    throw new ToolInputError(`This confirmation was already used. Nothing was changed by this call. If the user wants it again, call ${tool} without it.`);
  }
}

const formAnswer = z.object({ action: z.literal("accept"), content: z.object({ [CONFIRM]: z.string().max(300) }) });
const normal = (text: string) => text.trim().toLowerCase();

/**
 * The seal for this one situation. The SDK signs it (HMAC-SHA256), adds the
 * expiry and compares in constant time, but it binds only what we give it:
 * company, user, tool, input, the question as the user read it, and the way it
 * was asked. Change any of them and the seal is refused.
 */
async function sealFor(tenant: TenantContext, { tool, args }: ConfirmedCall, question: Question, route: "form" | "screen") {
  const bound = JSON.stringify([tenant.orgId, tenant.userId, tool, await sha256(JSON.stringify(args)), await sha256(JSON.stringify(question)), route]);
  const key = new TextEncoder().encode((env as unknown as { CONFIRMATION_KEY?: string }).CONFIRMATION_KEY ?? "");
  // A missing or short key throws here, so nothing runs unconfirmed.
  return createRequestStateCodec<{ nonce: string }>({ key, ttlSeconds: CONFIRMATION_SECONDS, bind: () => bound });
}

function askWithForm({ summary, type }: Question, requestState: string): InputRequiredResult {
  return inputRequired({
    inputRequests: {
      [CONFIRM]: inputRequired.elicit({
        message: summary,
        requestedSchema: {
          type: "object",
          properties: { [CONFIRM]: { type: "string", title: `Type ${type} to confirm`, maxLength: 300 } },
          required: [CONFIRM],
        },
      }),
    },
    requestState,
  });
}

/**
 * The answer that opens the card. It is no error, or the app might not open a
 * screen for it. The text is what the model reads, so it holds no token.
 */
function askOnScreen({ tool, args }: ConfirmedCall, { summary }: Question, token: string): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text:
          `${tool}: NOTHING IS SAVED YET. A card in the chat shows the user this, with a button:\n${summary}\n\n` +
          `Only the user can save it, by tapping that button within ${CONFIRMATION_SECONDS / 60} minutes. Ask them in one short sentence to check the card and tap it, and end your turn. ` +
          `Never say that it is saved, and don't call ${tool} again for it: a yes in the chat doesn't save it either. If you need to know whether they tapped, read the record.`,
      },
    ],
    structuredContent: { waitingForUser: summary },
    _meta: { confirmation: { tool, args, question: summary, token } },
  };
}

/** The output of a tool that may ask first: its result, or the question that waits for the user. */
export const orAsked = <Shape extends z.ZodRawShape>(output: z.ZodObject<Shape>) =>
  output.partial().extend({ waitingForUser: z.string().optional().describe("Nothing is saved yet: the user must tap the button on the card.") });

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
