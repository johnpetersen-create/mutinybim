import type { WalkState } from "./protocol";
import { WALKER_GONE_MS, WalkLeases } from "./walk-leases";

/** Who drives what in one walk: a lease (walk-leases.ts) on each part driven. */
export class WalkDrivers {
  private readonly seats = new WalkLeases(WALKER_GONE_MS);

  /** What one walker says, less anything about a part someone else is driving. */
  admit(connection: string, states: readonly WalkState[], now = Date.now()): WalkState[] {
    let drives = false;
    return states.filter((state) => {
      if (!state.drive) return true;
      if (state.value !== 1) return this.seats.free(state.id, connection, now);
      if (drives || !this.seats.hold(state.id, connection, now)) return false;
      drives = true;
      return true;
    });
  }

  leave(connection: string): void {
    this.seats.leave(connection);
  }
}
