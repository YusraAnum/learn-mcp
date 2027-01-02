// What every widget needs from its host (Claude, ChatGPT): the tool's input and
// result, the theme, and a way to call the server's tools. Standard MCP Apps
// messages only, so nothing here knows which host it runs in.
import { useState } from "react";
import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";

type ToolResult = Awaited<ReturnType<App["callServerTool"]>>;

/** The text of a result: the tool's own message when it failed. */
export function resultText(result: ToolResult): string {
  return result.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

/** The server answered, and the answer was no. Its message is written for the user. */
export class ToolRefused extends Error {}

/** What the server asks before it saves. It is in _meta, where the model doesn't see it. */
export interface Ask {
  tool: string;
  args: Record<string, unknown>;
  question: string;
  token: string;
}
const askIn = (result: ToolResult) => (result._meta as { confirmation?: Ask } | undefined)?.confirmation ?? null;

/** The server wants the user's yes first. The question is written for the user; the token goes back with the same call. */
export class ConfirmationNeeded extends Error {
  constructor(readonly question: string, readonly token: string) {
    super(question);
  }
}

export interface ToolApp<Data> {
  /** What the model passed to the tool. */
  input: Record<string, unknown>;
  /** The tool's structured result; null until it arrives. */
  data: Data | null;
  /** The question this screen was opened with, if there is one. */
  ask: Ask | null;
  /** Why there is nothing to show, in words for the user. */
  error: string | null;
  /** False when this host doesn't let a widget call tools. */
  canCallTools: boolean;
  /** Calls a tool through the host, which sends it with the user's own sign-in. */
  callTool: <Result>(name: string, args: Record<string, unknown>) => Promise<Result>;
  /** Lets the model know what the user did here, without a message in the chat. */
  tellModel: (text: string) => Promise<void>;
}

export function useToolApp<Data>(name: string): ToolApp<Data> {
  const [input, setInput] = useState<Record<string, unknown>>({});
  const [data, setData] = useState<Data | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    // Before connecting, or the first result could arrive with nobody listening.
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput(params.arguments ?? {});
      created.ontoolresult = (result) => {
        if (result.isError || !result.structuredContent) {
          setToolError(resultText(result) || "The tool returned nothing to show.");
          return;
        }
        setToolError(null);
        setAsk(askIn(result));
        setData(result.structuredContent as Data);
      };
      created.ontoolcancelled = () => setToolError("The request was cancelled.");
    },
  });
  useHostStyles(app, app?.getHostContext());

  return {
    input,
    data,
    ask,
    error: error ? "This screen couldn't connect to the chat." : toolError,
    canCallTools: Boolean(app?.getHostCapabilities()?.serverTools),
    async callTool<Result>(tool: string, args: Record<string, unknown>) {
      if (!app) throw new Error("This screen isn't connected to the chat yet.");
      const result = await app.callServerTool({ name: tool, arguments: args });
      const asked = askIn(result);
      if (asked) throw new ConfirmationNeeded(asked.question, asked.token);
      if (result.isError || !result.structuredContent) {
        // The tool's name at the front helps a model, not the person reading this.
        const text = resultText(result);
        throw new ToolRefused((text.startsWith(`${tool}: `) ? text.slice(tool.length + 2) : text) || "The server gave no answer.");
      }
      return result.structuredContent as Result;
    },
    async tellModel(text: string) {
      if (!app?.getHostCapabilities()?.updateModelContext) return;
      // Nice to have: if it fails, what the user did still counts.
      await app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
    },
  };
}
