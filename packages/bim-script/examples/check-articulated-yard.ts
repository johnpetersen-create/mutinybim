// SPDX-License-Identifier: Apache-2.0
/** G-473: caller-declared rectangles, not inferred model clearance. */
import { checks, defineScript, type ArticulatedYardInput } from "@permitzip/bim-script";

const chassis = {
  frontMm: 600, rearMm: 900, front: [140, 950, -150, 150], rear: [-1160, -160, -155, 155],
  limitMrad: 600, maxDiameterMm: 6000, budget: 256,
  legs: [
    { ms: 1500, mrad: [0, 600, 600], mmPerSec: [350, 900, 750] },
    { ms: 2000, mrad: [600, 600, 600], mmPerSec: [750, 800, 650] },
    { ms: 1500, mrad: [600, 50, -350], mmPerSec: [650, 450, 0] },
    { ms: 1000, mrad: [-350, -200, 0], mmPerSec: [0, -600, -450] },
  ], posts: [],
} satisfies ArticulatedYardInput;
export const ARTICULATED_YARD_CASES = [
  { label: "Left: remote bollard", input: { ...chassis, posts: [{ id: "remote", rect: [-820, -780, 580, 620] }] } },
  { label: "Right: rear sweep bollard", input: { ...chassis, posts: [{ id: "strike", rect: [-700, -660, -220, -180] }] } },
] as const satisfies readonly { label: string; input: ArticulatedYardInput }[];

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Replay changing articulation in the declared yard." },
  reads: {},
  parameters: {},
  async run(ctx) {
    for (const { label, input } of ARTICULATED_YARD_CASES) {
      const { witness } = await checks.articulatedYard(input);
      const { check } = await checks.articulatedYard(input, { witness });
      ctx.report(label, check);
    }
  },
});
