import type { CaptureDevice } from "@remoterelay/shared";

export interface DeviceOption {
  id: string;
  label: string;
}

/** Device choices for one kind; always offers "default" and keeps a currently-selected id that is no longer listed. */
export function buildDeviceOptions(
  devices: readonly CaptureDevice[],
  kind: CaptureDevice["kind"],
  selected: string,
  defaultLabel = "default",
): DeviceOption[] {
  const options: DeviceOption[] = [{ id: "default", label: defaultLabel }];
  for (const device of devices) {
    if (device.kind === kind && device.id !== "default" && !options.some((option) => option.id === device.id)) {
      options.push({ id: device.id, label: device.label || device.id });
    }
  }
  const current = selected === "" ? "default" : selected;
  if (!options.some((option) => option.id === current)) {
    options.push({ id: current, label: current });
  }
  return options;
}

export function selectedOrDefault(id: string): string {
  return id === "" ? "default" : id;
}
