import {
  SOURCE_LIMITS,
  type DesktopConfig,
  type ShortcutApp,
  type SourcePreview,
} from "@remoterelay/shared";
import { resolveMaxCustomSources } from "./licensing.js";

/** Shortcuts that are usable as input sources under the current plan (extras stay stored but hidden). */
export function selectActiveShortcuts(config: DesktopConfig, nowMs: number = Date.now()): ShortcutApp[] {
  return config.shortcutsApps.slice(0, resolveMaxCustomSources(config, nowMs));
}

export function findActiveShortcut(
  config: DesktopConfig,
  shortcutId: string,
  nowMs: number = Date.now(),
): ShortcutApp | null {
  const wanted = shortcutId.trim();
  if (!wanted) {
    return null;
  }
  return selectActiveShortcuts(config, nowMs).find((shortcut) => shortcut.id === wanted) ?? null;
}

/** sourceId 1 is the locked default; custom sources are numbered from 2 in shortcut order. */
export function buildSourcesPreview(shortcuts: readonly ShortcutApp[], maxCustomSources: number): SourcePreview[] {
  const preview: SourcePreview[] = [
    {
      sourceId: SOURCE_LIMITS.defaultSourceId,
      sourceName: "Default Source",
      sourceType: "system_default",
      originShortcutId: null,
      locked: true,
    },
  ];
  const limit = Math.max(0, Math.trunc(maxCustomSources));
  shortcuts.slice(0, limit).forEach((shortcut, index) => {
    preview.push({
      sourceId: SOURCE_LIMITS.defaultSourceId + 1 + index,
      sourceName: shortcut.name,
      sourceType: shortcut.type,
      originShortcutId: shortcut.id,
      locked: false,
    });
  });
  return preview;
}
