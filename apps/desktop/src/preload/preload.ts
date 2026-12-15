import { contextBridge, ipcRenderer } from "electron";
import { DESKTOP_BRIDGE_GLOBAL } from "@remoterelay/shared";
import { buildDesktopApi } from "./build-api.js";

contextBridge.exposeInMainWorld(DESKTOP_BRIDGE_GLOBAL, buildDesktopApi(ipcRenderer));
