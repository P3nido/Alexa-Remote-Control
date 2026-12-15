import type { Clock, MeetingPresence, MeetingPresenceProvider } from "@remoterelay/shared";
import { TypedEmitter, systemClock } from "../util/index.js";

/** Meeting presence that is set programmatically (browser extension bridge, tests). */
export class StaticMeetingPresenceProvider implements MeetingPresenceProvider {
  private readonly emitter = new TypedEmitter<{ change: MeetingPresence }>();
  private current: MeetingPresence;

  constructor(options: { initial?: MeetingPresence; clock?: Clock } = {}) {
    this.current = options.initial ?? {
      available: false,
      inMeeting: null,
      meetingName: null,
      source: null,
      updatedAt: (options.clock ?? systemClock).now().toISOString(),
    };
  }

  async get(): Promise<MeetingPresence> {
    return { ...this.current };
  }

  set(presence: MeetingPresence): void {
    this.current = { ...presence };
    this.emitter.emit("change", { ...this.current });
  }

  onChange(listener: (presence: MeetingPresence) => void): () => void {
    return this.emitter.on("change", listener);
  }
}
