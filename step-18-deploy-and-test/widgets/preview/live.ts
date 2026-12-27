// The page that scripts/browser-check.ts opens: a small host, like Claude or
// ChatGPT, that shows a widget with the deployed server's own HTML and answers.
// The script hands in both and makes the calls itself, so the user's token stays
// in Node and never reaches the browser. Never deployed.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

type Answer = Parameters<AppBridge["sendToolResult"]>[0];
declare global {
  interface Window {
    firstAnswer: () => Promise<{ html: string; input: Record<string, unknown>; result: Answer }>;
    callServer: (name: string, args: Record<string, unknown>) => Promise<Answer>;
  }
}

const theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
document.body.classList.toggle("dark", theme === "dark");
const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
const { html, input, result } = await window.firstAnswer();

const bridge = new AppBridge(null, { name: "browser-check", version: "1.0.0" }, { serverTools: {} }, { hostContext: { theme } });
bridge.oncalltool = ({ name, arguments: args }) => window.callServer(name, args ?? {});
bridge.onsizechange = ({ height }) => {
  if (height) frame.style.height = `${height}px`;
};
bridge.oninitialized = async () => {
  await bridge.sendToolInput({ arguments: input });
  await bridge.sendToolResult(result);
};

const target = frame.contentWindow!;
await bridge.connect(new PostMessageTransport(target, target));
// The rules a real host sets: the widget may load nothing from outside.
const rules = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">`;
frame.srcdoc = html.replace("<head>", () => `<head>${rules}`);
