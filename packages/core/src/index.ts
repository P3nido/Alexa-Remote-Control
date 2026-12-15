/**
 * @remoterelay/core public barrel. OWNED BY THE ARCHITECT - do not edit in feature tasks.
 * Each module folder owns its own index.ts and must export exactly the names listed in
 * docs/SPEC.md section 5 (no extra top-level names that could collide across modules).
 */
export * from "./alexa/index.js";
export * from "./policy/index.js";
export * from "./provisioning/index.js";
export * from "./mqtt/index.js";
export * from "./telemetry/index.js";
export * from "./power/index.js";
export * from "./sensors/index.js";
export * from "./config/index.js";
export * from "./secrets/index.js";
export * from "./ipc/index.js";
export * from "./integrations/index.js";
export * from "./util/index.js";
