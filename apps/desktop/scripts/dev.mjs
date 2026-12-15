// Dev loop: Vite dev server (renderer) + esbuild watch (main/preload) + Electron pointed at the dev server.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { buildMain, watchMain } from "./build-main.mjs";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

const server = await createServer({ configFile: path.join(desktopRoot, "vite.config.ts"), root: desktopRoot });
await server.listen();
const address = server.resolvedUrls?.local[0] ?? `http://localhost:${server.config.server.port ?? 5173}/`;

await buildMain();
const watcher = await watchMain();

// `require("electron")` resolves to the path of the electron binary.
const electronBinary = require("electron");
// Set REMOTERELAY_DISABLE_GPU=1 on machines where Chromium's GPU process cannot start.
const gpuArgs = process.env.REMOTERELAY_DISABLE_GPU === "1" ? ["--disable-gpu", "--in-process-gpu"] : [];
const child = spawn(String(electronBinary), [...gpuArgs, desktopRoot], {
  stdio: "inherit",
  env: { ...process.env, VITE_DEV_SERVER_URL: address },
});

let closing = false;
async function shutdown(code) {
  if (closing) {
    return;
  }
  closing = true;
  await watcher.dispose().catch(() => undefined);
  await server.close().catch(() => undefined);
  process.exit(code);
}

child.on("exit", (code) => void shutdown(code ?? 0));
process.on("SIGINT", () => {
  child.kill();
  void shutdown(0);
});
process.on("SIGTERM", () => {
  child.kill();
  void shutdown(0);
});
