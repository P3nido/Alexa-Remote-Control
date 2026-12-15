import { createServiceHost } from "./service-host.js";
import { describeServiceHostOptions, resolveServiceHostOptionsFromEnv } from "./options.js";

async function main(): Promise<void> {
  const options = resolveServiceHostOptionsFromEnv(process.env, process.platform);
  if (process.argv.slice(2).includes("--print-config")) {
    console.log(JSON.stringify(describeServiceHostOptions(options), null, 2));
    return;
  }

  const host = createServiceHost(options);
  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    console.log(`Received ${signal}, stopping service host`);
    host.stop().then(
      () => {
        process.exitCode = 0;
      },
      (error: unknown) => {
        console.error("Error while stopping service host", error instanceof Error ? error.message : error);
        process.exitCode = 1;
      },
    );
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));

  await host.start();
  const state = host.getState();
  console.log(`RemoteRelay service host started (version ${state.serviceVersion}, ${state.platform})`);
  console.log(`  API: ${options.apiBaseUrl}`);
  console.log(`  IPC endpoint: ${state.ipcEndpoint ?? "disabled"}`);
  console.log(`  HA bridge: ${state.haBridge.listening ? `http://${state.haBridge.host}:${state.haBridge.port}` : "disabled"}`);
  console.log(`  Power dry run: ${state.powerDryRun}`);
  console.log(`  Signed in: ${state.signedIn}`);
}

main().catch((error: unknown) => {
  console.error("Service host failed", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
