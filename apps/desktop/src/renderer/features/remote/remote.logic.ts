import {
  CONFIG_LIMITS,
  POWER_ACTIONS,
  REMOTE_KEY_DEFINITIONS,
  type PowerAction,
  type RemoteActionType,
  type RemoteBinding,
  type TestRemoteBindingPayload,
} from "@remoterelay/shared";

/** Action types that carry a target (app path, URL, key combo, command). */
export function actionNeedsPayload(actionType: RemoteActionType): boolean {
  return actionType !== "system_default" && actionType !== "nothing";
}

/** Payload after switching action type: cleared for system_default/nothing, otherwise kept. */
export function payloadForAction(actionType: RemoteActionType, previous: string): string {
  return actionNeedsPayload(actionType) ? previous : "";
}

/** Returns one binding per remote key, in definition order, filling gaps with system defaults. */
export function ensureAllKeys(bindings: readonly RemoteBinding[]): RemoteBinding[] {
  const byKey = new Map(bindings.map((binding) => [binding.keyId, binding] as const));
  return REMOTE_KEY_DEFINITIONS.map((definition) => {
    const existing = byKey.get(definition.keyId);
    if (existing) {
      return existing;
    }
    const created: RemoteBinding = {
      keyId: definition.keyId,
      label: definition.label,
      actionType: "system_default",
      payload: "",
      sourceOverrides: [],
    };
    return definition.keyId === "power_toggle" ? { ...created, systemPowerAction: POWER_ACTIONS[0] } : created;
  });
}

function mapBinding(
  bindings: readonly RemoteBinding[],
  keyId: string,
  update: (binding: RemoteBinding) => RemoteBinding,
): RemoteBinding[] {
  return bindings.map((binding) => (binding.keyId === keyId ? update(binding) : binding));
}

export function setBindingAction(bindings: readonly RemoteBinding[], keyId: string, actionType: RemoteActionType): RemoteBinding[] {
  return mapBinding(bindings, keyId, (binding) => {
    const next: RemoteBinding = { ...binding, actionType, payload: payloadForAction(actionType, binding.payload) };
    if (keyId === "power_toggle" && actionType === "system_default" && next.systemPowerAction === undefined) {
      next.systemPowerAction = POWER_ACTIONS[0];
    }
    return next;
  });
}

export function setBindingPayload(bindings: readonly RemoteBinding[], keyId: string, payload: string): RemoteBinding[] {
  const trimmed = payload.slice(0, CONFIG_LIMITS.maxPayloadLength);
  return mapBinding(bindings, keyId, (binding) =>
    actionNeedsPayload(binding.actionType) ? { ...binding, payload: trimmed } : binding,
  );
}

/** Only meaningful on `power_toggle`; ignored for other keys. */
export function setPowerAction(bindings: readonly RemoteBinding[], keyId: string, action: PowerAction): RemoteBinding[] {
  if (keyId !== "power_toggle") {
    return [...bindings];
  }
  return mapBinding(bindings, keyId, (binding) => ({ ...binding, systemPowerAction: action }));
}

export function setSourceOverride(
  bindings: readonly RemoteBinding[],
  keyId: string,
  sourceId: number,
  actionType: RemoteActionType,
  payload: string,
): RemoteBinding[] {
  return mapBinding(bindings, keyId, (binding) => {
    const entry = { sourceId, actionType, payload: payloadForAction(actionType, payload).slice(0, CONFIG_LIMITS.maxPayloadLength) };
    const others = binding.sourceOverrides.filter((override) => override.sourceId !== sourceId);
    return { ...binding, sourceOverrides: [...others, entry].sort((a, b) => a.sourceId - b.sourceId) };
  });
}

export function removeSourceOverride(bindings: readonly RemoteBinding[], keyId: string, sourceId: number): RemoteBinding[] {
  return mapBinding(bindings, keyId, (binding) => ({
    ...binding,
    sourceOverrides: binding.sourceOverrides.filter((override) => override.sourceId !== sourceId),
  }));
}

/** Payload for `testRemoteBinding`; the power action only applies to the system-default power key. */
export function buildTestPayload(binding: RemoteBinding, override?: { actionType: RemoteActionType; payload: string }): TestRemoteBindingPayload {
  const actionType = override?.actionType ?? binding.actionType;
  const payload = override?.payload ?? binding.payload;
  const result: TestRemoteBindingPayload = {
    actionType,
    payload: payloadForAction(actionType, payload),
    keyId: binding.keyId,
  };
  if (binding.keyId === "power_toggle" && actionType === "system_default") {
    result.systemPowerAction = binding.systemPowerAction ?? POWER_ACTIONS[0];
  }
  return result;
}

export function bindingsEqual(a: readonly RemoteBinding[], b: readonly RemoteBinding[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
