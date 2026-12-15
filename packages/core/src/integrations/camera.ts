import { DEFAULT_ALEXA_CAMERA_ID, SCREEN_CAMERA_IDS } from "@remoterelay/shared";
import type { CameraAdapter, CaptureDevice, Clock, SnapshotResult } from "@remoterelay/shared";
import { systemClock } from "../util/index.js";

/** Smallest valid JPEG (1x1 pixel), base64. */
const STATIC_JPEG_BASE64 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

/** Fake camera/screen adapter for tests and headless runs. */
export class MockCameraAdapter implements CameraAdapter {
  private readonly clock: Clock;
  private readonly flags = new Map<string, boolean>();
  readonly snapshotCalls: string[] = [];

  constructor(options: { clock?: Clock } = {}) {
    this.clock = options.clock ?? systemClock;
  }

  async listDevices(): Promise<CaptureDevice[]> {
    return [
      { id: DEFAULT_ALEXA_CAMERA_ID, label: "Mock webcam", kind: "video", isDefault: true },
      ...SCREEN_CAMERA_IDS.map((id) => ({ id, label: "Mock screen", kind: "screen" as const, isDefault: false })),
    ];
  }

  async snapshot(cameraId: string): Promise<SnapshotResult> {
    this.snapshotCalls.push(cameraId);
    return {
      cameraId,
      mimeType: "image/jpeg",
      encoding: "base64",
      imageBase64: STATIC_JPEG_BASE64,
      byteLength: Buffer.from(STATIC_JPEG_BASE64, "base64").length,
      capturedAt: this.clock.now().toISOString(),
    };
  }

  async setCaptureEnabled(cameraId: string, enabled: boolean): Promise<void> {
    this.flags.set(cameraId, enabled);
  }

  isCaptureEnabled(cameraId: string): boolean {
    return this.flags.get(cameraId) ?? false;
  }
}
