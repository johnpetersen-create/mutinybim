import type { WalkState } from "./protocol";
import { WALKER_GONE_MS, WalkLeases } from "./walk-leases";

/** Who drives what in one walk: a lease (walk-leases.ts) on each part driven. */
export class WalkDrivers {
  private readonly seats = new WalkLeases(WALKER_GONE_MS);

  /**
   * What one walker says, less anything about a part someone else is driving.
   * Only where that part set loads down still goes out: whoever drives it now
   * may have got on while their line was down, and never heard.
   */
  admit(connection: string, states: readonly WalkState[], now = Date.now()): WalkState[] {
    let drives = false;
    return states.flatMap((state) => {
      const { drive } = state;
      if (!drive) return [state];
      if (state.value !== 1) {
        if (this.seats.free(state.id, connection, now)) return [state];
        const loads = drive.loads?.filter(({ on }) => !on) ?? [];
        return loads.length > 0 ? [{ ...state, drive: { ...drive, loads } }] : [];
      }
      if (drives || !this.seats.hold(state.id, connection, now)) return [];
      drives = true;
      return [state];
    });
  }

  leave(connection: string): void {
    this.seats.leave(connection);
  }
}
