// SPDX-License-Identifier: Apache-2.0
import type { PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { lateralSystemOf } from "./lateral-from-model";
import { LATERAL_HOLD_DOWNS_DRAWN_KEY, LATERAL_SYSTEM_CLASS } from "./lateral-settings";
import { holdDownsOf } from "./lateral-views";

/**
 * A guest gets where the hold-downs stand, and nothing they came from. Which
 * ends lift is worked out from the stated forces, capacities and their
 * sources, and those stay behind.
 */
export const LATERAL_PLAY_VALUES: PlayValuesRow = {
  id: "structural.lateral_system",
  keys: [],
  forClass: {
    classId: LATERAL_SYSTEM_CLASS,
    keys: [LATERAL_HOLD_DOWNS_DRAWN_KEY],
    read(el, elements): Record<string, string> {
      const read = lateralSystemOf(elements, el);
      const at = read ? holdDownsOf(read).map((d) => [d.at.x, d.at.y, d.z]) : [];
      return at.length ? { [LATERAL_HOLD_DOWNS_DRAWN_KEY]: JSON.stringify(at) } : {};
    },
  },
};
