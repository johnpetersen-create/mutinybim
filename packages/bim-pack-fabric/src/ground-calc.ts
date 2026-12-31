import { z } from "zod";
import { defineCalc, type CalcValue } from "@permitzip/bim-pack/runtime";
import { FDM_CITE, forceDensityInputSchema } from "./calcs";
import { sailToGround, type SailToGroundInput } from "./ground";
import { FABRIC_CALC } from "./ids";

type CalcCitation = CalcValue["cite"][number];
const STATICS_CITE: CalcCitation = {
  source: "method",
  code: "Statics",
  edition: null,
  clause: "Balance of forces at a pinned joint",
  text: "Balance of forces at the top of each mast; whole structure checked again for force and moment",
};

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const name = z.string().trim().min(1).max(60);

/** Zod writes an absent key as `undefined`; the solver takes it left out. */
function asSail(sail: {
  readonly load_case: string;
  readonly net: z.output<typeof forceDensityInputSchema>;
  readonly masts: SailToGroundInput["masts"];
  readonly held_corners?: readonly string[] | undefined;
}): SailToGroundInput {
  const { anchors_m, branches, loads_kN } = sail.net;
  return { load_case: sail.load_case, net: { anchors_m, branches, ...(loads_kN ? { loads_kN } : {}) }, masts: sail.masts, ...(sail.held_corners ? { held_corners: sail.held_corners } : {}) };
}

export const sailToGroundInputSchema = z
  .object({
    /** What the net carries. Every force that comes out belongs to this one case. */
    load_case: z.string().trim().min(1, "name the load case").max(120),
    net: forceDensityInputSchema,
    masts: z
      .array(
        z
          .object({
            id: name,
            corner: z.string().min(1),
            base_m: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()], {
              error: "give the position of the mast's foot. Without it the mast has no height, and nothing can be handed to a footing",
            }),
            stays_m: z.array(point).min(1).max(2),
          })
          .strict(),
      )
      .max(24),
    held_corners: z.array(z.string().min(1)).max(100).optional(),
  })
  .strict()
  // Refused here, as bad input, so a sheet or a drawing gets the reason in words instead of an error.
  .superRefine((sail, ctx) => {
    const solved = sailToGround(asSail(sail));
    if (!solved.ok) ctx.addIssue({ code: "custom", message: solved.reason });
  });

export const FABRIC_SAIL_TO_GROUND_CALC = defineCalc({
  id: FABRIC_CALC.sailToGround,
  version: "0.1.0",
  domain: "fabric",
  title: "Sail to ground: masts, stays and the force on each footing",
  summary:
    "Solves a cable net for one named load case, then carries each corner's pull through a pinned mast and one or two stays to the ground. Gives the force on every mast foot, stay anchor and held corner (kN), checked for force and moment. Refuses a corner nothing holds, a mast with no height and a stay that would push. Statics only: no buckling, self-weight, stretch or load factors.",
  codeFamily: null,
  needsModel: false,
  input: sailToGroundInputSchema,
  example: {
    load_case: "Pre-tension only",
    net: {
      anchors_m: { A1: [2, 2, 3], A2: [-2, 2, 1], A3: [-2, -2, 3], A4: [2, -2, 1] },
      branches: ["A1", "A2", "A3", "A4"].map((from) => ({ from, to: "C", q_kN_per_m: 2 })),
    },
    masts: [
      { id: "M1", corner: "A1", base_m: [2, 2, 0], stays_m: [[4, 4, 0]] },
      { id: "M2", corner: "A3", base_m: [-2, -2, 0], stays_m: [[-4, -4, 0]] },
    ],
    held_corners: ["A2", "A4"],
  },
  run(input) {
    const solved = sailToGround(asSail(input));
    if (!solved.ok) throw new Error(solved.reason);
    const g = solved.ground;
    const cite = [STATICS_CITE, FDM_CITE];
    const stays = g.masts.flatMap((m) => m.stays);
    const most = (list: readonly number[]) => list.reduce((a, b) => Math.max(a, b), 0);
    const lifting = g.masts.filter((m) => m.compression_kN < 0);
    return {
      values: [
        { key: "load_case", label: "Load case", value: g.load_case, unit: null, cite },
        { key: "case_mark", label: "Case mark, made from the inputs", value: g.case_mark, unit: null, cite },
        { key: "max_compression_kN", label: "Most compression in a mast", value: most(g.masts.map((m) => m.compression_kN)), unit: "kN", cite },
        { key: "max_stay_tension_kN", label: "Most tension in a stay", value: most(stays.map((s) => s.tension_kN)), unit: "kN", cite },
        { key: "max_uplift_kN", label: "Most uplift on one place in the ground", value: most(g.ground.map((p) => p.force_kN[2])), unit: "kN", cite },
        { key: "force_left_over_kN", label: "Force left over", value: g.maxForceError_kN, unit: "kN", cite },
        { key: "moment_left_over_kNm", label: "Moment left over", value: g.maxMomentError_kNm, unit: "kN.m", cite },
      ],
      steps: [
        { label: "Shape and corner pulls", detail: `Solved the net for "${g.load_case}": ${g.net.branches.length} cables, ${Object.keys(g.net.anchors_m).length} corners.`, cite: [FDM_CITE] },
        ...g.masts.map((m) => ({
          label: `Mast ${m.id}`,
          detail: `Holds corner ${m.corner}. Compression ${m.compression_kN.toFixed(3)} kN over ${m.length_m.toFixed(3)} m; stays ${m.stays.map((s) => `${s.tension_kN.toFixed(3)} kN`).join(" and ")}.`,
          cite: [STATICS_CITE],
        })),
        { label: "Balance", detail: `Ground forces less loads: ${g.maxForceError_kN.toExponential(2)} kN and ${g.maxMomentError_kNm.toExponential(2)} kN·m.`, cite: [STATICS_CITE] },
      ],
      issues: [
        {
          severity: "info" as const,
          message: "Forces for one load case, with no load factors. Not checked: mast buckling, self-weight, stretch, wind, the corner fittings, and the ground anchors and footings themselves.",
          cite: [STATICS_CITE],
        },
        ...lifting.map((m) => ({ severity: "warning" as const, message: `Mast ${m.id} is being lifted off its foot by ${(-m.compression_kN).toFixed(3)} kN, so its foot has to hold it down.`, cite: [STATICS_CITE] })),
      ],
      detail: g,
    };
  },
});
