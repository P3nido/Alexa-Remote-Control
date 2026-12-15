import type { CloudApp } from "../../app.js";
import type { UserRecord } from "../../store.js";
import type { Router } from "../router.js";
import { registerAuthRoutes } from "./auth.js";
import { registerDeviceRoutes } from "./devices.js";
import { registerDevRoutes } from "./dev.js";
import { registerMeRoutes } from "./me.js";
import { registerPageRoutes } from "./pages.js";

export function registerAllRoutes(router: Router<UserRecord>, app: CloudApp): void {
  registerPageRoutes(router, app);
  registerAuthRoutes(router, app);
  registerMeRoutes(router, app);
  registerDeviceRoutes(router, app);
  registerDevRoutes(router, app);
}
