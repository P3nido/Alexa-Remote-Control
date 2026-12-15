# @remoterelay/daemon

The headless service host. It runs with the SYSTEM service role and owns the MQTT connection,
power actions, telemetry, system sensors and the local IPC server. Anything that needs the
interactive desktop (keys, app launch, camera, source selection) is proxied to the user app over
IPC.

## Run

From the repository root:

```
npm run daemon
npm run daemon -- --print-config
```

`--print-config` prints the resolved options without secrets and exits. SIGINT and SIGTERM stop
the host cleanly.

## Configuration

`src/main.ts` reads these environment variables (see `.env.example` for defaults):

| Variable | Effect |
|---|---|
| REMOTERELAY_API_BASE_URL | Cloud API base URL (default `http://127.0.0.1:8790`) |
| REMOTERELAY_DATA_DIR | Data directory (default per platform) |
| REMOTERELAY_LOG_LEVEL | Log level |
| REMOTERELAY_SERVICE_IPC_ENDPOINT | IPC named pipe or socket path |
| REMOTERELAY_POWER_DRY_RUN | `1` (default) simulates power actions. `0` or `false` runs real ones |
| REMOTERELAY_SECRET_BACKEND | `dpapi` (Windows default) or `file` |
| REMOTERELAY_HA_BRIDGE_PORT | Home Assistant bridge port on 127.0.0.1 (default 8793) |
| REMOTERELAY_ALEXA_MQTT_KEEPALIVE_SECONDS | MQTT keepalive, 30-1200 |
| REMOTERELAY_ALEXA_MQTT_RECONNECT_PERIOD_MS | MQTT reconnect period, 1000-60000 |
| REMOTERELAY_ALEXA_MQTT_PUBLISH_TIMEOUT_MS | MQTT publish timeout, 100-500 |

Programmatic options (`ServiceHostOptions`) also cover the process runner, secret protector,
clock, fetch and MQTT connect functions, plus `sensorPollSeconds` (default 60) and
`licenseRefreshMs` (default 15 minutes). Tests use these to run without real side effects.

## Command pipeline

Each Alexa command travels from MQTT to an acknowledgement:

1. The payload is decoded. A decode failure produces an ack with status `INVALID`.
2. The command is mapped to a service command. An unsupported mapping produces status `UNSUPPORTED`.
3. The command is executed with origin `alexa_mqtt`:
   - Routing classifies it. Unsupported commands return `UNSUPPORTED`.
   - The plan gate checks the license. A plan that does not allow the feature returns `REJECTED` with `PLAN_REQUIRED`.
   - The arguments are validated. Invalid arguments return `INVALID`.
   - The route runs: service (power, capture device list, telemetry, integration), user app proxy
     (requires a connected user app, otherwise `USER_SESSION_UNAVAILABLE`), or control plane
     (config and auth sync, service state).
4. The result becomes an ack on the ack topic. The daemon also emits a local event, sends
   telemetry and records the audit trail.

## Data files in the data directory

- `desktop-config.json`: desktop configuration. Contains no tokens.
- `alexa-credentials.json`: Alexa device credentials, encrypted.
- `auth-session.json`: auth session, encrypted. A 401 triggers one token refresh.
- Bounded JSON logs for the audit trail and recent events.
- A 32-byte key file when the `file` secret backend is used. It is created once with mode 0600.

Credentials are provisioned only when they are missing, after a 30-second cooldown. `syncAuth`
with no session stops MQTT and deletes the credentials.

## Safety

- Power actions are dry-run unless `REMOTERELAY_POWER_DRY_RUN` is exactly `0` or `false`. A dry-run
  ack reports `executionStatus: dry_run`, which counts as success.
- The daemon never powers a PC on. Power-on needs a Wake-on-LAN packet from another device.
- Logs never contain tokens, private keys, passwords or pairing codes.
- To run as a Windows service, see `scripts/windows/README.md`.
