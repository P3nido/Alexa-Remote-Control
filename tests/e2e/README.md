# End-to-end tests

Real mock cloud (HTTP + embedded aedes MQTT broker) + real daemon `createServiceHost`, all in-process,
on `127.0.0.1` ephemeral ports, temp dirs and unique pipe names. Power is always dry-run with a
recording process runner; nothing is ever shut down.

Run: `npx vitest run tests/e2e`

| Suite | Covers |
|---|---|
| `alexa-loop` | provision -> connect; all 8 actions and their ack status/errorCode; every invalid fixture; oversized payloads; ack echo fields; telemetry |
| `plan-enforcement` | free/pro/expired/canceled gating, downgrade after provisioning, trial, `maxActiveDevices` |
| `ipc-proxy` | MQTT -> service -> user app over the pipe; routing classes (service / proxy / control plane / unsupported, `power.on`); line-JSON protocol errors (`invalid_json`, `invalid_message`, `unsupported_version`) |
| `extended-routing` | `alexaMapping.extendedRouting` (`remote.key.execute`, `ui.app.launch`) |
| `reconnect` | cloud/broker restart on the same ports; daemon reconnects |

`helpers.ts`: `createE2e`, `bringOnline`, `sendAlexa` (publish via cloud + `waitForAck`), `injectRaw`,
`createFakeUserApp`, `waitFor`.

Note: the broker ACL stops any device client from publishing on the command topic, and the cloud only
publishes well-formed commands. Malformed/raw payloads are therefore delivered by emitting on the
daemon's own MQTT client (`injectRaw`); the ack still travels over the real broker.
