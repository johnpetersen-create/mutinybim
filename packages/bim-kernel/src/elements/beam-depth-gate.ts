import { refuse, registerEditHook } from "../command-core";
import { beamTooSteepForSquareDepth } from "./beam-depth";
import { coreElementName, decidingUndo } from "./feature";

/** Why a square depth can't be stored while an older app or server would read the beam. */
export const SQUARE_DEPTH_OLDER_PEER = "This beam's depth can't be measured square to it yet: the model server, or another app open on this model, is an older version that would draw a sloped beam too shallow. Update it, then try again";

/**
 * However an edit gets there (drawn, placed again, an end raised, the depth's measure changed), a beam whose depth
 * is square to it stays at 45° or less: its vertical depth grows without limit as it nears plumb.
 */
registerEditHook("beam-square-depth", (_base, working, touchedIds) => {
  if (decidingUndo()) return;
  for (const id of touchedIds) {
    const beam = working[id];
    if (beam?.kind !== "beam" || !beamTooSteepForSquareDepth(beam)) continue;
    refuse("invalid_value", `${coreElementName(beam)} would be steeper than 45°. Its depth is measured square to it, and its ends are plumb, so that depth stops describing it past 45°. Lower the slope, or draw a member that steep as a brace or a column`, [id]);
  }
});
