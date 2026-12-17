// No imports: the Building Model page reads this through `@permitzip/bim-sync/branch-limits`, and the package root would put the sequencer and hub in its first load.

/** Most ids one `state_at` may ask for (a schedule page, a merge part). */
export const STATE_AT_MAX_IDS = 5000;

/** Most changesets one `undo_history` answer carries: an undo further back than this is refused in words. */
export const UNDO_HISTORY_MAX_CHANGESETS = 300;
