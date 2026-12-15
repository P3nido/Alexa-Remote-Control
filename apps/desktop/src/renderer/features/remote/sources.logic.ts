import { SOURCE_LIMITS, type ShortcutApp, type ShortcutAppType, type SourcePreview } from "@remoterelay/shared";
import { buildSourcesPreview } from "@remoterelay/core/policy";

export interface ClassifiedSource {
  shortcut: ShortcutApp;
  index: number;
  /** Input source id (2..), or null when the entry is above the plan limit. */
  sourceId: number | null;
  active: boolean;
}

/** Entries beyond `maxCustomSources` stay stored but are inactive (no source id). */
export function classifySources(shortcuts: readonly ShortcutApp[], maxCustomSources: number): ClassifiedSource[] {
  return shortcuts.map((shortcut, index) => {
    const active = index < maxCustomSources;
    return {
      shortcut,
      index,
      active,
      sourceId: active ? SOURCE_LIMITS.defaultSourceId + 1 + index : null,
    };
  });
}

export interface SourceLimitInfo {
  count: number;
  max: number;
  inactiveCount: number;
  canAdd: boolean;
}

export function computeSourceLimit(shortcuts: readonly ShortcutApp[], maxCustomSources: number): SourceLimitInfo {
  const count = shortcuts.length;
  return {
    count,
    max: maxCustomSources,
    inactiveCount: Math.max(0, count - maxCustomSources),
    // The renderer draft is capped at max(plan limit, stored count), so growth beyond the limit would be dropped.
    canAdd: count < maxCustomSources && count < SOURCE_LIMITS.maxStoredCustomSources,
  };
}

/** Next free `custom-<n>` id. */
export function nextShortcutId(existing: readonly ShortcutApp[]): string {
  const used = new Set(existing.map((shortcut) => shortcut.id));
  let n = existing.length + 1;
  while (used.has(`custom-${n}`)) {
    n += 1;
  }
  return `custom-${n}`;
}

export function targetRequired(type: ShortcutAppType): boolean {
  return type !== "nothing";
}

export function isShortcutValid(shortcut: Pick<ShortcutApp, "name" | "type" | "target">): boolean {
  return shortcut.name.trim().length > 0 && (!targetRequired(shortcut.type) || shortcut.target.trim().length > 0);
}

export function addShortcut(
  shortcuts: readonly ShortcutApp[],
  maxCustomSources: number,
  draft: Pick<ShortcutApp, "name" | "type" | "target">,
): ShortcutApp[] | null {
  if (!computeSourceLimit(shortcuts, maxCustomSources).canAdd || !isShortcutValid(draft)) {
    return null;
  }
  const entry: ShortcutApp = {
    id: nextShortcutId(shortcuts),
    name: draft.name.trim(),
    type: draft.type,
    target: targetRequired(draft.type) ? draft.target.trim() : "",
  };
  return [...shortcuts, entry];
}

export function updateShortcut(shortcuts: readonly ShortcutApp[], id: string, patch: Partial<Omit<ShortcutApp, "id">>): ShortcutApp[] {
  return shortcuts.map((shortcut) => {
    if (shortcut.id !== id) {
      return shortcut;
    }
    const next = { ...shortcut, ...patch };
    return targetRequired(next.type) ? next : { ...next, target: "" };
  });
}

export function removeShortcut(shortcuts: readonly ShortcutApp[], id: string): ShortcutApp[] {
  return shortcuts.filter((shortcut) => shortcut.id !== id);
}

/** Preview the HomeKit/Alexa input sources the draft would expose (default source + active entries). */
export function previewSources(shortcuts: readonly ShortcutApp[], maxCustomSources: number): SourcePreview[] {
  return buildSourcesPreview(shortcuts, maxCustomSources);
}
