# Alexa Remote Control

A reverse-engineering study of a desktop daemon for voice control of a Windows PC through Alexa
(cloud, then MQTT, then a local daemon), written in TypeScript. It talks only to a **local mock
cloud** and contains no production endpoints, client ids or domains.

> 🚧 **Status: work in progress.** This project is under active development and is not finished.
> The architecture, the mock cloud, the daemon and the desktop app already run end to end locally,
> but new features are still being added and parts of the interface may change.

### What works today

- Simulated Alexa commands flowing through the mock cloud, MQTT and the local daemon.
- Power actions (shutdown, hibernate, suspend) in dry-run mode by default.
- Headless daemon and Electron desktop app, with unit and end-to-end tests.

### Not implemented yet

- Remote key and shortcut commands over Alexa (currently `NOT_IMPLEMENTED` unless extended routing is enabled).
- HomeKit and Matter integrations (currently stubs).
- Further features are planned and will be listed here as they are built.

## Scope and safety

- Everything runs locally and offline: a mock cloud (HTTP `/v1` plus an aedes MQTT broker), a
  headless service daemon, and an Electron desktop app.
- **Power actions are dry-run by default.** Real shutdown, hibernate or suspend runs only when
  `REMOTERELAY_POWER_DRY_RUN` is exactly `0` or `false`.
- The daemon never powers a PC on. Power-on needs a Wake-on-LAN packet from another device.
- HomeKit and Matter are stubs in this project.
- Remote key and shortcut commands arriving over Alexa are `NOT_IMPLEMENTED` unless extended
  routing is enabled.
- The app lock is a UI lock only. It is not a security boundary.

## Prerequisites

- Node.js 22 or later (`engines.node` is `>=22`).
- Windows 10 x64 is the primary target. Linux and macOS run the tests and use their own power
  commands.

## Install

```
npm install
```

When you only run tests and do not need the Electron binary, set `ELECTRON_SKIP_BINARY_DOWNLOAD=1`
before `npm install` (for example `set ELECTRON_SKIP_BINARY_DOWNLOAD=1` in cmd, or
`$env:ELECTRON_SKIP_BINARY_DOWNLOAD = "1"` in PowerShell).

## Quick start

1. Start the mock cloud: `npm run mock-cloud`. It listens on `127.0.0.1:8790` (HTTP) and
   `127.0.0.1:1884` (MQTT) and prints the seed users.
2. Optional: in a second terminal, start the standalone daemon **as your own user**, for example
   `$env:REMOTERELAY_DATA_DIR = "$env:TEMP\rr-daemon"; npm run daemon` in PowerShell. It starts without
   credentials, and provisions Alexa credentials and connects MQTT once the desktop app syncs a session to it.
   If you skip this step, the desktop app runs the same service host in-process (embedded mode).
3. Run the desktop app in development: `npm run desktop:dev` (needs the Electron binary). Open Account and
   sign in with `demo@remoterelay.test` / `demo-password`. Integrations > Amazon Alexa should then show
   `Connection: connected`. The thing name there is `rr-thing-<deviceId>`.
4. Send a simulated Alexa command: `npm run send-command -- --device <deviceId> --action power.turn_off`.
   It prints the ack JSON and exits with 0 when the status is `SUCCEEDED` (here with `executionStatus: dry_run`),
   otherwise 1.

Other root scripts: `npm run desktop:build` builds the desktop app (renderer, main and preload) into
`apps/desktop/dist`. `docs/REVIEW.md` has the full command list and the security review.

The service named pipe uses Node's default ACL. A daemon running as LocalSystem (the WinSW default) cannot be
reached by a standard-user desktop app, so run the daemon as your own user during development. See
`docs/REVIEW.md` section 5.

## Tests and typecheck

```
npx vitest run          # unit tests (also: npm test)
npm run test:e2e        # end-to-end tests under tests/e2e
npm run typecheck       # tsc for every workspace that has a typecheck script
npx tsc --noEmit -p tsconfig.json   # tests/e2e and fixtures (not covered by the workspace scripts)
npm run desktop:build   # renderer + main + preload bundles (does not launch Electron)
```

## Repository layout

| Path | Contents |
|---|---|
| `packages/shared` | Zod contracts, constants and limits, i18n keys (isomorphic) |
| `packages/core` | Domain modules: alexa, policy, provisioning, mqtt, telemetry, power, sensors, config, secrets, ipc, integrations |
| `apps/mock-cloud` | Local stand-in for the cloud: `/v1` REST API, aedes broker, dev CLI |
| `apps/daemon` | Headless service host (SYSTEM service role) |
| `apps/desktop` | Electron app: main process, preload, React renderer |
| `scripts/windows` | WinSW service template and helper scripts (documentation, not run by the build) |
| `tests/e2e` | End-to-end tests |
| `fixtures` | Shared MQTT command fixtures |
| `docs` | `SPEC.md` (architecture and contracts), `REVIEW.md` (review, security notes, run commands) |

## Environment variables

| Variable | Default | Used by |
|---|---|---|
| REMOTERELAY_API_BASE_URL | http://127.0.0.1:8790 | daemon, desktop, CLI |
| REMOTERELAY_DATA_DIR | per `resolveDataDir` | daemon, desktop |
| REMOTERELAY_LOG_LEVEL | info | all |
| REMOTERELAY_SERVICE_IPC_ENDPOINT | `\\.\pipe\remoterelay.service.v1` (win) | daemon, desktop |
| REMOTERELAY_EMBEDDED_SERVICE | 1 | desktop |
| REMOTERELAY_POWER_DRY_RUN | 1 (dry run) | daemon |
| REMOTERELAY_SECRET_BACKEND | dpapi (win) / file | daemon, desktop |
| REMOTERELAY_HA_BRIDGE_PORT | 8793 | daemon |
| REMOTERELAY_AUTH_CALLBACK_PORT | 8787 | desktop (reserved, browser flow) |
| REMOTERELAY_ALEXA_MQTT_KEEPALIVE_SECONDS | 60 (30-1200) | core/mqtt |
| REMOTERELAY_ALEXA_MQTT_RECONNECT_PERIOD_MS | 5000 (1000-60000) | core/mqtt |
| REMOTERELAY_ALEXA_MQTT_PUBLISH_TIMEOUT_MS | 500 (100-500) | core/mqtt |
| REMOTERELAY_MOCK_HTTP_PORT / _MQTT_PORT | 8790 / 1884 | mock-cloud |
| REMOTERELAY_MOCK_DATA_FILE | (in-memory) | mock-cloud |
| REMOTERELAY_FAKE_UPDATE | 0 | desktop (simulated updater) |

A complete, commented list is in `.env.example`.

## Windows service

The daemon can run as a Windows service through the WinSW wrapper. See
`scripts/windows/README.md` for why `sc.exe` cannot register Node directly, and for the install
and uninstall steps.
