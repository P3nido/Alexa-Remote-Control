// Bundles the Electron main process and preload script with esbuild (CJS, node20, electron external).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, context } from "esbuild";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** @returns esbuild options shared by the one-shot build and the dev watcher */
export function createBuildOptions() {
  return {
    absWorkingDir: desktopRoot,
    entryPoints: {
      "main/main": "src/main/main.ts",
      "preload/preload": "src/preload/preload.ts",
    },
    outdir: "dist",
    outExtension: { ".js": ".cjs" },
    bundle: true,
    platform: "node",
    target: "node20",
    format: "cjs",
    external: ["electron"],
    sourcemap: true,
    logLevel: "info",
  };
}

export async function buildMain() {
  await build(createBuildOptions());
}

/** Starts an esbuild watcher; resolves with the context (call `.dispose()` to stop). */
export async function watchMain() {
  const ctx = await context(createBuildOptions());
  await ctx.watch();
  return ctx;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  buildMain().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
