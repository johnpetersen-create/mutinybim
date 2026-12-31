import { fourCornerNet } from "./four-corner-net";
import type { SailToGroundInput } from "./ground";

/** Made-up Showcase sail: 6 m square, two corners up on masts and two low corners held by something else. Pre-tension only. */
export const FABRIC_SHOWCASE_SAIL: SailToGroundInput = {
  load_case: "Pre-tension only",
  net: fourCornerNet({
    corners_m: { A1: [3, 3, 4.5], A2: [-3, 3, 2.5], A3: [-3, -3, 4.5], A4: [3, -3, 2.5] },
    divisions: 6,
    q_inside_kN_per_m: 1,
    q_edge_kN_per_m: 6,
  }),
  masts: [
    { id: "M1", corner: "A1", base_m: [3.4, 3.4, 0], stays_m: [[6.5, 4.5, 0], [4.5, 6.5, 0]] },
    { id: "M2", corner: "A3", base_m: [-3.4, -3.4, 0], stays_m: [[-6.5, -4.5, 0], [-4.5, -6.5, 0]] },
  ],
  held_corners: ["A2", "A4"],
};
