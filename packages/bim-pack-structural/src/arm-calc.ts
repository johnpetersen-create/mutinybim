// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { ratioOf, qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { armSpecSchema } from "./arm-behavior";
import { ARM_STRESS_CAVEAT, armBodies, solveArm } from "./arm-stress";

/** `struct.arm_stress` on the calc point: the same solver the walk colors a machine with, from the arm's data and how far each link is turned. */
export const ARM_STRESS_CALC_ID = "struct.arm_stress";
export const ARM_STRESS_CALC_VERSION = "1.0.0";

export interface ArmStressTable {
  readonly rams: readonly { readonly name: string; readonly push_kn: number; readonly oil_mpa: number | null }[];
  readonly links: readonly { readonly name: string; readonly peak_mpa: number; readonly peak_at_mm: number; readonly share_of_yield: number }[];
}
type Output = CalcOutput<ArmStressTable | null>;
type Value = Output["values"][number];
type Citation = Value["cite"][number];

const method = (clause: string, detail: string): Citation => ({ source: "method", code: "Statics and elastic beam theory", edition: null, clause, detail, text: `${clause}: ${detail}` });
const STATICS = method("Statics of a pinned arm", "each link in balance, tip to foot; moments about its pin give the ram's force");
const BEAM = method("Elastic beam theory", "σ = N/A - M·d/I, τ = V·Q/(2·web·I), combined as √(σ² + 3τ²)");
const OIL = method("Ram pressure", "force over the whole bore when it pushes, over the bore less the rod when it pulls, with no pressure on the other side");

const armStressInputSchema = z.strictObject({
  arm: armSpecSchema.describe("The arm, as a part type's struct.arm behavior holds it: points are [y, z] in mm as drawn, weights in kg, yield in MPa"),
  turns_deg: z.array(z.number().finite().min(-360).max(360)).min(1).max(8).describe("How far each link is turned from the link before it, foot to tip, from the way it is drawn. Up is positive."),
});

const round = (v: number, places: number) => Number(v.toFixed(places));
const refusal = (message: string): Output => ({ values: [], steps: [], issues: [{ severity: "error", message, cite: [] }], detail: null });

function runArmStress({ arm, turns_deg: turns }: z.output<typeof armStressInputSchema>): Output {
  if (turns.length !== arm.links.length) return refusal(`The arm has ${arm.links.length} links, so give ${arm.links.length} turns, not ${turns.length}.`);
  const answer = solveArm(arm, armBodies(arm, turns));
  if ("noAnswer" in answer) return refusal(`${answer.noAnswer}.`);

  const yieldCite: Citation = { source: "design_criteria", code: "Stated yield", edition: null, clause: "yieldMpa", detail: arm.yieldSource, text: `${arm.yieldMpa} MPa: ${arm.yieldSource}` };
  const yields = qty("stress", arm.yieldMpa, "MPa");
  const rams = answer.rams.map(({ name, push, oil }) => ({ name, push_kn: round(to(push, "kN"), 3), oil_mpa: oil === undefined ? null : round(to(oil, "MPa"), 3) }));
  const links = answer.links.map(({ name, peak, peakAtMm }) => ({ name, peak_mpa: round(to(peak, "MPa"), 3), peak_at_mm: round(peakAtMm, 1), share_of_yield: round(ratioOf(peak, yields), 4) }));
  const values = [
    ...rams.flatMap(({ name, push_kn, oil_mpa }, i): Value[] => [
      { key: `ram_${i + 1}_push`, label: `${name}: push (+) or pull (-)`, value: push_kn, unit: "kN", cite: [STATICS] },
      ...(oil_mpa === null ? [] : [{ key: `ram_${i + 1}_oil`, label: `${name}: oil pressure`, value: oil_mpa, unit: "MPa", cite: [OIL] } satisfies Value]),
    ]),
    ...links.flatMap(({ name, peak_mpa, peak_at_mm, share_of_yield }, i): Value[] => [
      { key: `box_${i + 1}_peak`, label: `${name}: largest stress`, value: peak_mpa, unit: "MPa", cite: [BEAM] },
      { key: `box_${i + 1}_peak_at`, label: `${name}: where, along its path`, value: peak_at_mm, unit: "mm", cite: [BEAM] },
      { key: `box_${i + 1}_share_of_yield`, label: `${name}: share of the stated yield`, value: share_of_yield, unit: "ratio", cite: [BEAM, yieldCite] },
    ]),
  ];
  /** The peak is at a face, a web-to-flange joint or the middle (the cut rule's five depths). */
  const depthWords = (name: string, depth: number) => {
    if (depth === 0) return "the middle of the box";
    const face = Math.abs(depth) * 2 === arm.links.find((link) => link.name === name)?.box?.depthMm;
    return `the ${depth > 0 ? "upper" : "lower"} ${face ? "face" : "web-to-flange joint"}`;
  };
  const steps = answer.links.map(({ name, peakAtMm, peakSide, peakDepthMm, cut }): Output["steps"][number] => {
    const { n, v, m } = cut(peakAtMm, peakSide);
    return {
      label: `${name}, at its largest stress`,
      detail: `At ${depthWords(name, peakDepthMm)}, on the ${peakSide} side of the cut: N ${round(to(n, "kN"), 2)} kN, V ${round(to(v, "kN"), 2)} kN, M ${round(to(m, "kN.m"), 2)} kN·m`,
      cite: [STATICS, BEAM],
    };
  });
  return {
    values,
    steps: [{ label: "Rams", detail: "Tip to foot: the turning effect of everything beyond a pin, over the ram's distance from that pin", cite: [STATICS] }, ...steps],
    issues: [
      { severity: "info", message: ARM_STRESS_CAVEAT, cite: [] },
      { severity: "info", message: "A box's own weight is taken as steel at 7,850 kg/m³. Compare the result with the maker's own load chart before relying on it.", cite: [] },
      // A value just over yield may still display as 1.0000 in the table.
      ...answer.links.filter(({ peak }) => ratioOf(peak, yields) > 1).map(({ name, peak }): Output["issues"][number] => {
        const percent = round(ratioOf(peak, yields) * 100, 0);
        const warning = percent === 100 ? "exceeds the stated yield by less than 0.5%" : `is at ${percent}% of the stated yield`;
        return { severity: "error", message: `${name} ${warning}, so elastic beam theory no longer holds.`, cite: [yieldCite] };
      }),
    ],
    detail: { rams, links },
  };
}

export const ARM_STRESS_CALC = defineCalc({
  id: ARM_STRESS_CALC_ID,
  version: ARM_STRESS_CALC_VERSION,
  domain: "struct",
  title: "Stress in a jointed arm",
  summary:
    "An excavator's or crane's arm holding a load still: the push or pull in each ram, its oil pressure, and the largest stress in each steel box and where it is. Give the arm's pins, rams and boxes and how far each link is turned. Not a rating.",
  codeFamily: null,
  needsModel: false,
  input: armStressInputSchema,
  example: {
    arm: {
      house: "mast", yieldMpa: 250, yieldSource: "Sample value", fullColorMpa: 100,
      links: [{ name: "Jib", bodies: ["jib"], pin: [0, 3000], path: [[0, 3000], [4000, 3000]], ram: { name: "Jib ram", base: [0, 1000], eye: [2000, 2800], boreMm: 80, rodMm: 45 }, box: { widthMm: 200, depthMm: 300, webMm: 8, flangeMm: 10 } }],
      load: { body: "load", at: [4000, 3000], massKg: 1000 },
    },
    turns_deg: [20],
  },
  run: (input) => runArmStress(input),
});
