# Architecture and security review: findings, fixes, remaining risks

Date: 2026-12-15. Scope: the whole repository. 

## 1. Final status

| Check | Result |
|---|---|
| `npx tsc --noEmit -p` shared, core, mock-cloud, daemon, desktop (main+preload), desktop renderer, root (tests/fixtures) | 7 of 7 clean |
| `npx vitest run` (whole suite) | 48 files, 448 tests passing (was 441 before the review; 7 tests added) |
| `npx vitest run tests/e2e` | 5 files, 56 tests passing (see the flake note in section 5) |
| `npm run desktop:build` | renderer (Vite), `dist/main/main.cjs` and `dist/preload/preload.cjs` (esbuild) build without errors |

Electron was not launched, the Windows service scripts were not executed,
and every power action stayed dry-run.

## 2. Fixes made in this review

| # | Area | Problem | Fix |
|---|---|---|---|
| F1 | core/secrets | `DpapiSecretProtector` put the base64 plaintext (or ciphertext) on the `powershell.exe -Command` line, where any local user can read it from the process list. | `ProcessRunOptions.stdin` added to the shared port. `NodeProcessRunner` writes it to the child and closes stdin. The DPAPI script is now constant and reads the payload with `[Console]::In.ReadToEnd()`. The test asserts that the payload is on stdin and not in argv. The real DPAPI round trip passes on this machine. The test-only `testRunner.ts` was removed (the test uses `NodeProcessRunner`). |
| F2 | shared + daemon + desktop main | `config.sync`, `integration.reconcile`, `integration.homeassistant.pairing.refresh` and `service.state.get` had argument and result shapes that T11 assumed. | Zod contracts in `packages/shared/src/service-ipc.ts`: `ConfigSyncArgs/Result`, `IntegrationReconcileArgs/Result`, `CredentialsSyncResult`, `HaPairingRefreshResult`, `ServiceStateGetResultSchema`, `EmptyArgsSchema`. The daemon validates args with them (bad args return `INVALID`/`INVALID_ARGS`; `integration.reconcile` now honours `force`). Desktop `ServiceConnection` builds args from the types and parses every result with the schema. New daemon IPC test checks all four commands over a real pipe. |
| F3 | daemon IPC | The command origin in an IPC message is declared by the client. A local peer could claim `desktop_ui` (no plan gate) or any other origin. | The daemon IPC handler forces `origin: "service_ipc"` for every command received over the pipe or socket. Test added. |
| F4 | desktop user-app proxy | `ui.app.launch {type, target}` (including `terminal_command`, run with a shell) was accepted for non-external origins. Over IPC the origin is spoofable, and a process squatting the pipe name could send forged `proxy.request` messages. | The raw `{type, target}` form is always rejected with `ORIGIN_NOT_ALLOWED` on the service path. Only configured shortcuts (`shortcutId`) can be launched. The local UI still launches targets directly in main (`runShortcutApp`, `testRemoteBinding`), so no feature is lost. |
| F5 | daemon sensors | The standalone service (usually SYSTEM) ran custom-sensor shell commands from config that a less-privileged user app can push with `config.sync` or `config.patch`. That is a local privilege escalation path. | `SystemSensorProvider` option `runCustomCommands`. The daemon passes `false` whenever it runs its own IPC server, so custom sensors report `available:false` there. The embedded host (same user as the desktop) still runs them. Test added. |
| F6 | core/mqtt | Plaintext `mqtt://` or `ws://` was accepted for any host, which would send the broker password in clear text. | `buildMqttClientOptions` throws `INSECURE_MQTT_ENDPOINT` unless the transport is TLS or the host is loopback (the mock broker). Test added. |
| F7 | core/integrations HA bridge | There was no DNS-rebinding guard, and the 6-digit pairing code could be guessed without limit. | The `Host` header must be 127.0.0.1, localhost or [::1] (otherwise 421). Five wrong codes burn the active code. Tests added. |
| F8 | desktop main | `setDisplayMediaRequestHandler` granted screen capture to any frame. | It now grants capture only when `request.frame.url` is the app's own renderer. |
| F9 | desktop renderer CSP | `object-src` and `base-uri` were not set. In dev, the React Refresh inline preamble and the HMR websocket were blocked by the production CSP. | `object-src 'none'; base-uri 'self'` added to `index.html`. A serve-only Vite plugin relaxes `script-src`/`connect-src` for the dev server; the built `dist/renderer/index.html` keeps the strict policy. |
| F10 | i18n | The renderer showed raw identifiers for permission kinds and states, the microphone selector, MQTT topic labels, custom sensor types and the default device. | 16 English keys added to `I18N_EN` and translated in all six locale files (pt-BR, es, fr, de, it, ca). `CameraCard`, `SensorsCard` and `AlexaCard` use them. `buildDeviceOptions` takes a localized default label. The parity test is green. |
| F11 | power from the UI (open item 1b) | No IPC method for power. The Dashboard buttons call `testRemoteBinding` with `systemPowerAction`. | Kept, to keep the 48-method contract unchanged. The path was verified: `power.off {mode}` goes through routing, the `remote_shutdown` plan gate and `PowerController` (dry-run by default). Documented as SPEC section 12 deviation 8. New controller test: signed out it is rejected, with Pro it runs as `dry_run`. |

## 3. Contract conformance (checklist item 1e)

- All 48 `DESKTOP_INVOKE_CHANNELS` are registered by `registerDesktopIpc` (`handlerCount` is asserted in
  `ipc-registry.test.ts`). The preload builds 48 invoke methods, 8 `on*` subscriptions and 2 senders from the shared
  maps (`build-api.test.ts`). `DESKTOP_CONTRACT_GUARD` keeps channels and contract in sync at compile time.
- Every handler first checks `isTrustedSender`: the sender frame URL must be the packaged renderer directory or the
  dev-server origin. It then validates the first argument with `DESKTOP_INVOKE_PAYLOAD_SCHEMAS` when a schema exists.
  Methods without a schema take no argument, or ignore it (`authCancel`). Send channels validate their payload with
  zod in the controller.
- Abuse review:
  - `runShortcutApp` and `triggerRemoteKey` take only an id (120 chars at most) that is looked up in config.
  - `testRemoteBinding` can launch an app, a URL or a terminal command that the renderer supplies. This is by design (the
    user's own UI, sandboxed renderer, strict CSP, sender-frame check).
  - `pickAppTarget` only returns a path from the OS file dialog.
  - `ui.browser.navigate` is not implemented (`NOT_IMPLEMENTED`), and raw `ui.app.launch` is refused (F4).
  - `ProcessInputAdapter` uses `execFile` (no shell) for `cmd /c start "" <target>` and rejects cmd metacharacters
    (`& | < > ^ " %` and CR/LF). Web URLs must be http(s). The SendKeys script is built only from a fixed key table.
  - `shell: true` is used only for user-configured terminal commands and custom sensors (see F5).
  - `shell.openExternal` is only reached through `isSafeExternalUrl` (http/https only), except the constant
    `ms-settings:privacy-webcam`. `setWindowOpenHandler` always denies, and `will-navigate` blocks non-app URLs.
  - `BrowserWindow`: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`,
    `allowRunningInsecureContent: false`.
- Core barrel: `tsc` passes, so the `export *` barrel has no name collisions.
- No production identifiers (domains, cloud hosts, client ids) are present in source files.

## 4. Security review summary

| Topic | State |
|---|---|
| Secrets in logs | Not found. The logger takes explicit meta only. Tokens, private keys, passwords and pairing codes are never logged. `--print-config` prints no secrets. The device-code `userCode` travels as a daemon event, by design, so the UI can show it. |
| Token storage | Desktop: `EncryptedJsonStore` with Electron `safeStorage`, falling back to DPAPI or a file key. Daemon: DPAPI (Windows) or AES-256-GCM with a key file. Tokens are never written to the config file (a test asserts this). |
| TLS | Cloud calls use `fetch` with default verification. `rejectUnauthorized: true` is set for `mqtts://`. There is no `NODE_TLS_REJECT_UNAUTHORIZED` and no `rejectUnauthorized: false`. Plaintext MQTT is loopback-only (F6). |
| Mock broker ACL | Username and password are checked in constant time against the provisioned device, and the client id must match. A device may subscribe only to its own command topic and publish only to its own ack and telemetry topics (max size enforced). Tested. |
| HA bridge | Binds to loopback only (the constructor refuses other hosts). Host-header guard and pairing attempt limit (F7). Bearer tokens are stored as sha256 hashes and compared in constant time. Body limit 64 KiB. |
| App lock | **UI-only.** PBKDF2 hash in the local config, checked in the renderer. Anyone with file access can remove it. The UI text says it is not encryption. |
| Plan gating | Enforced in the service executor for every origin (the desktop cannot bypass it, see F3), and server-side by the mock for provisioning and the device window. |

## 5. Remaining risks and gaps (not fixed)

1. **Named-pipe ACL.** Node and libuv create `\\.\pipe\remoterelay.service.v1` with the default DACL. That DACL gives
   full control to SYSTEM, Administrators and the creator, and only read access to Everyone. A standard-user desktop
   app therefore cannot write to a daemon that runs as LocalSystem (the WinSW default), and falls back to embedded
   mode at best. A production build needs an explicit DACL, for example "interactive users: read/write", set by a
   native helper or a PowerShell-created pipe. A peer check (the client's session id or SID) would also be needed,
   because the origin is now ignored (F3). For development, run the daemon as the same user as the desktop app
   (section 7).
2. **Pipe squatting.** If the daemon is not running, any local process can create the pipe name. The desktop then
   connects to it and answers its `proxy.request` messages. F4 removes the arbitrary-launch primitive. Configured
   shortcuts, remote bindings and source selection can still be triggered, and a forged `service.state.get` answer
   can mislead the UI. A fix needs server identity, which is the same native work as item 1.
3. `testRemoteBinding` and remote bindings of type `terminal_command` run shell commands by design. A compromised
   renderer could run commands as the user. The mitigations are sandboxing, CSP, the sender check and no remote
   content.
4. The `ALEXA_ACTIVE_SOURCE_CHANGED` and `CAMERA_CAPTURE_SWITCH_CHANGED` telemetry events are declared but not emitted.
5. The renderer bundle is about 500 KB (zod and policy are bundled into it). This is a performance matter only.
6. **Flaky test.** `tests/e2e/reconnect.e2e.test.ts` failed once in four full-suite runs, with the second ack timing
   out after a broker restart. It passes alone (1.8 s) and in the other runs. The likely cause is the 500 ms MQTT
   publish timeout under heavy parallel load: the ack publish times out and the ack is dropped without a retry. The
   the publish timeout is limited to 100-500 ms. A real deployment would benefit from one retry of a failed ack
   publish.
7. Real webcam and screen capture in the main process is a stub (`MockCameraAdapter`). Live WebRTC is terminated in
   the renderer, and Alexa snapshots return a placeholder JPEG. HomeKit and Matter are stubs. Updates are simulated.

## 6. How to run everything

All commands run from the repository root. Node 22 or later is required.

```
npm install                       # once; set ELECTRON_SKIP_BINARY_DOWNLOAD=1 first if you never launch Electron
```

Checks:

```
npx tsc --noEmit -p packages/shared/tsconfig.json
npx tsc --noEmit -p packages/core/tsconfig.json
npx tsc --noEmit -p apps/mock-cloud/tsconfig.json
npx tsc --noEmit -p apps/daemon/tsconfig.json
npx tsc --noEmit -p apps/desktop/tsconfig.json
npx tsc --noEmit -p apps/desktop/tsconfig.renderer.json
npx tsc --noEmit -p tsconfig.json          # tests/e2e + fixtures
npm run typecheck                          # the per-workspace typecheck scripts
npx vitest run                             # whole suite
npx vitest run tests/e2e                   # end-to-end only
npm run desktop:build                      # renderer (Vite) + main/preload (esbuild) into apps/desktop/dist
```

Manual end-to-end session (PowerShell; use three terminals):

```
# terminal 1: mock cloud (HTTP 127.0.0.1:8790, MQTT 127.0.0.1:1884, prints the seed users)
npm run mock-cloud

# terminal 2 (optional): standalone daemon as YOUR user, so the desktop app can open the pipe.
# Without it the desktop app runs the same service host in-process ("embedded" mode).
$env:REMOTERELAY_DATA_DIR = "$env:TEMP\rr-daemon"; npm run daemon

# terminal 3: desktop app in development (Vite dev server + esbuild watch + Electron)
npm run desktop:dev
```

In the app, open Account and sign in with `demo@remoterelay.test` / `demo-password` (Pro). "Sign in with browser"
uses the device-code flow instead: the mock's `/device` page lists the pending code, and you approve it with
`POST /v1/auth/device/approve {"userCode":"..."}` using the bearer token of a signed-in user (see the
`Invoke-RestMethod` login below). After sign-in the service registers
this computer, provisions Alexa credentials and connects MQTT. Integrations > Amazon Alexa then shows
`Connection: connected`, and its thing name is `rr-thing-<deviceId>`.

Send a simulated Alexa command (the default seed user is used for the dev login):

```
npm run send-command -- --device <deviceId> --action power.turn_off      # ack SUCCEEDED, executionStatus dry_run
npm run send-command -- --device <deviceId> --action source.select --source 2
npm run send-command -- --device <deviceId> --action power.turn_on       # ack UNSUPPORTED (POWER_ON_REQUIRES_EXTERNAL_SENDER)
```

To list device ids without the UI:

```
$t = (Invoke-RestMethod -Method Post http://127.0.0.1:8790/v1/auth/login -ContentType application/json -Body '{"email":"demo@remoterelay.test","password":"demo-password"}').accessToken
Invoke-RestMethod http://127.0.0.1:8790/v1/devices -Headers @{ Authorization = "Bearer $t" }
```

Power stays simulated unless `REMOTERELAY_POWER_DRY_RUN` is exactly `0` or `false`; do not change it on a machine you
care about. The Windows-service wrapper is described in `scripts/windows/README.md`. Remember the pipe ACL limit
(section 5, item 1) when the daemon runs as LocalSystem.

## 7. Field notes (Windows 10)
- **Pipe name.** The default service pipe is `\\.\pipe\remoterelay.service.v1`. If another program on the machine already uses that
  name, the desktop app may connect to it and log "Ignoring malformed IPC line from service". Set `REMOTERELAY_SERVICE_IPC_ENDPOINT`
  to a private pipe name (for example `\\.\pipe\rea-demo.service.v1`) when testing.
- **Electron GPU process fails in restricted sessions** (`GPU process exited ... -1073741790`). `apps/desktop/scripts/dev.mjs` honors
  `REMOTERELAY_DISABLE_GPU=1` (adds `--disable-gpu --in-process-gpu`).
- The Vite dev server listens on `http://localhost:5173/` (IPv6 `[::1]`), not `127.0.0.1`.
- **Renderer crash in restricted sessions.** In a session that restricts child processes of the Chromium sandbox (for example an
  automation sandbox), the packaged app logs `Renderer process crashed` and no window appears, because the window is only shown on
  `ready-to-show`. Launching with `--no-sandbox` (diagnostic only, never for normal use) loads the page, the preload bridge
  (`window.remoteRelayDesktop`) and the full flow. A normal double-click launch from the desktop is not affected.
- **Provisioning right after sign-in (fixed).** In embedded mode the desktop app now provisions the Alexa device and connects MQTT
  immediately after sign-in, like the IPC path, instead of waiting for the next 15-minute background tick. Verified on the packaged
  build: sign-in, provisioning, MQTT connected, and `power.turn_off` acked `SUCCEEDED` with `executionStatus: dry_run`.
