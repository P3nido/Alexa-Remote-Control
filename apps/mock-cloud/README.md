# @remoterelay/mock-cloud

A local stand-in for the cloud. It provides the `/v1` REST API, an aedes MQTT broker and a dev
CLI. It is an independent server: it does not import `@remoterelay/core`. Everything is local
and uses test-only values.

## Run

```
npm run mock-cloud
```

Defaults: HTTP on `127.0.0.1:8790` (`REMOTERELAY_MOCK_HTTP_PORT`), MQTT on `127.0.0.1:1884`
(`REMOTERELAY_MOCK_MQTT_PORT`). Set `REMOTERELAY_MOCK_DATA_FILE` to persist data to a JSON file.
Without it, all data is kept in memory. The server prints its URLs and the seed users at startup.

## Routes

All routes are served under the API base URL. `:deviceId`, `:intentId` and `:email` are path
parameters.

| Route | Purpose |
|---|---|
| `/v1/auth/login` | Password login |
| `/v1/auth/refresh` | Refresh tokens |
| `/v1/auth/device/start` | Start the device-code flow |
| `/v1/auth/device/token` | Poll for device-code tokens (pending until approved) |
| `/v1/auth/device/approve` | Approve a pending device code (mock only) |
| `/v1/me/profile` | User profile |
| `/v1/me/profile/location` | Profile location |
| `/v1/me/profile/legal-acceptance` | Record legal acceptance |
| `/v1/me/license` | Current license |
| `/v1/me/license/trial` | Start the one-time Pro trial (2 hours) |
| `/v1/me/billing` | Billing summary |
| `/v1/me/interaction-cloud-state` | Interaction cloud state |
| `/v1/me/interaction-events` | Interaction events |
| `/v1/devices` | List and create devices |
| `/v1/devices/:deviceId` | Get, update and delete a device |
| `/v1/alexa/account-linking` | Account linking status |
| `/v1/devices/:deviceId/alexa/integration` | Alexa integration for a device |
| `/v1/devices/:deviceId/alexa/provision-intents` | Create a provision intent (paid plans only) |
| `/v1/devices/:deviceId/alexa/provision-intents/:intentId/finalize` | Finalize: signs the CSR with the mock CA |
| `/v1/dev/devices/:deviceId/commands` | Dev: publish a command to a device (mock only) |
| `/v1/dev/devices/:deviceId/acks` | Dev: list acks for a device (mock only) |
| `/v1/dev/users/:email/plan` | Dev: set a user's plan (mock only) |
| `/healthz` | Health check |

Plain HTML pages also exist: `/device` (pending device codes for the device-code flow), `/billing`,
`/pricing`, `/legal` and `/apps/:platform`. The desktop app opens these from its external links.

Device enforcement: a free plan allows two active devices. Extra devices are returned with
`isActive: false` and `DEVICE_DISABLED_BY_PLAN`. Provision intents return `403 PLAN_REQUIRED` for
plans that are not paid and active.

## Seed users (test values, `.test` domain)

| Email | Password | Plan |
|---|---|---|
| demo@remoterelay.test | demo-password | pro, active |
| free@remoterelay.test | free-password | free |
| ultimate@remoterelay.test | ultimate-password | ultimate, active |

## MQTT topics

Each provisioned device has `thingName = rr-thing-<deviceId>` and `clientId = rr-<deviceId>`.
Its topics are:

- `rr/v1/devices/<thingName>/command`: the device subscribes here (QoS 1).
- `rr/v1/devices/<thingName>/ack`: the device publishes acks here.
- `rr/v1/devices/<thingName>/telemetry`: the device publishes telemetry here.

The broker authenticates with the device's username and password, which must match the client
id. A device may subscribe only to its own command topic and publish only to its own ack and
telemetry topics. Other topics are denied.

## Dev CLI

Start the server first (`npm run mock-cloud`), then:

```
npm run send-command -- --device <id> --action power.turn_off
npm run send-command -- --device <id> --action source.select --source 2
npm run send-command -- --device <id> --action camera.snapshot --camera computer_webcam
npm run send-command -- --device <id> --action shortcut.run --shortcut default-spotify-app
npm run send-command -- --device <id> --action power.turn_off --email demo@remoterelay.test --password demo-password --timeout 10000
npm run send-command -- --help
```

Options: `--device` (required), `--action` (required), `--key`, `--shortcut`, `--source`,
`--camera`, `--api` (default `http://127.0.0.1:8790`), `--email` and `--password` (to log in), and
`--timeout` (ms). The CLI logs in, posts the command, polls the acks, prints the ack JSON, and
exits 0 when the status is `SUCCEEDED`, otherwise 1.
