import type { WalkState } from "./protocol";

/** A walker not heard from for this long has gone: others stop drawing them, and what they drove is free. */
export const WALKER_GONE_MS = 4500;

/**
 * Who drives what in one walk. The first to say so has it until they get off,
 * leave or go quiet, and nobody drives two things.
 *
 * Nobody is told "no". A walker who hears that someone else is at the wheel
 * knows they are not, since only the one who has it is ever passed on.
 */
export class WalkDrivers {
  private readonly seats = new Map<string, { readonly by: string; readonly heardAt: number }>();

  /** What one walker says, less anything about a part someone else is driving. */
  admit(connection: string, states: readonly WalkState[], now = Date.now()): WalkState[] {
    let drives: string | null = null;
    return states.filter((state) => {
      if (!state.drive) return true;
      const seat = this.seats.get(state.id);
      if (seat && seat.by !== connection && now - seat.heardAt < WALKER_GONE_MS) return false;
      if (state.value !== 1) {
        this.seats.delete(state.id);
        return true;
      }
      if (drives !== null) return false;
      drives = state.id;
      this.leave(connection);
      this.seats.set(state.id, { by: connection, heardAt: now });
      return true;
    });
  }

  /** They stopped walking, or their connection closed. */
  leave(connection: string): void {
    for (const [id, { by }] of this.seats) if (by === connection) this.seats.delete(id);
  }
}
