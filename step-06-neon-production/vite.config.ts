// How cf dev, cf build and cf deploy build this Worker: Cloudflare's Vite
// plugin, which reads cloudflare.config.ts. The tests have their own config
// (vitest.config.ts), so this file only covers dev and deploy builds.
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
});
