// Builds each widget into one self-contained HTML file, widgets/dist/<name>.html:
//   npm run build:widgets
// One file, because the frame a widget runs in may not load anything from
// another address: React, the MCP Apps library and the styles are all inside.
// src/widgets.ts imports the files, so this runs before dev, tests and deploy.
import { renameSync, statSync } from "node:fs";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const WIDGETS = ["sales-dashboard", "sales-forecast", "sales-chart", "orders-table", "order-form", "order-draft", "import-status", "task-status", "my-plan"];
const root = join(import.meta.dirname, "..", "widgets");

for (const name of WIDGETS) {
  await build({
    configFile: false, // vite.config.ts is the Worker's
    logLevel: "warn",
    root: join(root, name),
    plugins: [react(), viteSingleFile()],
    build: {
      outDir: join(root, "dist"),
      emptyOutDir: false,
      // Keep light-dark() in the styles as written. For older browsers the build
      // rewrites it to follow the computer's theme, which can differ from the
      // chat's and leave pale text on a white page.
      cssTarget: "esnext",
    },
  });
  const file = join(root, "dist", `${name}.html`);
  renameSync(join(root, "dist", "index.html"), file);
  console.log(`widgets/dist/${name}.html  ${Math.round(statSync(file).size / 1024)} KB`);
}
