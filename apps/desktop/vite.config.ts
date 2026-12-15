import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Dev server only: the React Fast Refresh preamble is an inline <script>, and HMR uses a
 * websocket, both of which the production CSP in index.html blocks. The built app keeps the strict CSP.
 */
const devCsp: Plugin = {
  name: "remoterelay-dev-csp",
  apply: "serve",
  transformIndexHtml(html) {
    return html.replace(
      "connect-src 'self'",
      "connect-src 'self' ws://localhost:5173 ws://127.0.0.1:5173; script-src 'self' 'unsafe-inline'",
    );
  },
};

export default defineConfig({
  root: __dirname,
  base: "./",
  plugins: [react(), devCsp],
  build: {
    outDir: "dist/renderer",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
