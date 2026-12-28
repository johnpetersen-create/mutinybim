// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- box-fill
 * Checks three boxes under NEC 2023 314.16. The volumes and wires are example inputs: read the real volume off the box.
 * Say so when a box has no clamps, studs or terminal blocks (0 or an empty list). Left out, the answer is "Not verified".
 */
import { defineScript, electrical, units, type BoxFillSpec } from "@permitzip/bim-script";

const in3 = (value: number) => units.of("volume", value, "in3");
const none = { internalClamps: 0, luminaireStuds: 0, luminaireHickeys: 0, terminalBlocks: [] };

const boxes: readonly BoxFillSpec[] = [
  // The switch has 14 AWG on it, so it counts by 14 even though 12 AWG passes through the same box.
  {
    ...none, box: "Switch and receptacle", boxVolume: in3(32), volumeSource: "marked on the box", internalClamps: 2,
    conductors: [{ size: "12", count: 4 }, { size: "14", count: 2 }],
    devices: [{ label: "Receptacle", largestConductor: "12", gangs: 1 }, { label: "Switch", largestConductor: "14", gangs: 1 }],
    equipmentGrounds: [{ size: "12", count: 2 }, { size: "14", count: 1 }],
  },
  // Six grounds: one allowance for the first four, then a quarter for each of the other two.
  { ...none, box: "Junction box", boxVolume: in3(21), volumeSource: "marked on the box", conductors: [{ size: "12", count: 9 }], devices: [], equipmentGrounds: [{ size: "12", count: 6 }] },
  // Nobody has said whether this one has clamps or terminal blocks.
  { box: "Unfinished survey", boxVolume: in3(30), conductors: [{ size: "12", count: 2 }], devices: [], luminaireStuds: 0, luminaireHickeys: 0, equipmentGrounds: [] },
];

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    for (const box of boxes) {
      const answer = electrical.boxFill(ctx, { ...box, necEdition: "2023" });
      if (!answer.ok) throw new Error(answer.reason);
      ctx.report(box.box ?? "Box", {
        ...Object.fromEntries(answer.run.values.map((v) => [v.key, v.value])),
        issues: answer.run.issues.map((i) => i.message),
      });
    }
  },
});
