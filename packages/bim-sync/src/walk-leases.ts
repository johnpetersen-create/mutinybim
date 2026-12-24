/** A walker not heard from for this long has gone: others stop drawing them, and what they drove is free. */
export const WALKER_GONE_MS = 4500;

/**
 * A round is anyone's to go on with once the one who runs it was quiet this
 * long. They say something several times in it (`WALK_ROUND_BEAT_MS`), so it
 * takes a stalled page or a lost line. Taking over loses nothing but what the
 * stalled page did meanwhile, so this can be short.
 */
export const WALK_ROUND_QUIET_MS = 1500;

/**
 * Who has what in one walk, one person each: the wheel of a truck, or the
 * round of a game everyone plays. The first to say so has it until they let
 * go, leave or go quiet, and nobody has two.
 *
 * Nobody is told "no". Whoever hears that someone else has it knows they
 * don't, since only the one who has it is ever passed on. What a lease is for
 * is never read here.
 */
export class WalkLeases {
  private readonly held = new Map<string, { readonly by: string; readonly rank: number; readonly heardAt: number }>();

  constructor(private readonly quietMs: number) {}

  /** Whether someone else has it. One of a lower rank gives way: a guest to a member. */
  taken(id: string, by: string, now: number, rank = 0): boolean {
    const lease = this.held.get(id);
    return lease !== undefined && lease.by !== by && lease.rank >= rank && now - lease.heardAt < this.quietMs;
  }

  /** Have it, or go on having it. False when someone else does. */
  hold(id: string, by: string, now: number, rank = 0): boolean {
    if (this.taken(id, by, now, rank)) return false;
    this.leave(by);
    this.held.set(id, { by, rank, heardAt: now });
    return true;
  }

  /** Let go of it, or say so for someone who went quiet. False while someone else has it. */
  free(id: string, by: string, now: number, rank = 0): boolean {
    if (this.taken(id, by, now, rank)) return false;
    this.held.delete(id);
    return true;
  }

  /** They stopped walking, or their connection closed. */
  leave(by: string): void {
    for (const [id, lease] of this.held) if (lease.by === by) this.held.delete(id);
  }
}
