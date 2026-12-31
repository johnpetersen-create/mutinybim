/**
 * The calculation sheet for one sail down to the ground (`fabric.sail_to_ground_calc`).
 * Every number comes from running `fabric.sail_to_ground` on the case the block
 * holds. A case it refuses prints the reason and no numbers.
 */
import { materializeSail } from "./supports";
import { unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import { optionPieces, readOptionPieces, type CalcSheetInput, type CalcSheetSpec, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { activePackSet, CALC_POINT } from "@permitzip/bim-pack/runtime";
import type { SailToGround, SailToGroundInput } from "./ground";
import { FABRIC_CALC, FABRIC_SHEET } from "./ids";
import { FALLBACK_CALC_CRITERIA, fmtNum, fmtResidual, KN_TO_KIP, M_TO_FT, roundForCalc, type CableNetSheetOptions } from "./sheet";
import type { Vec3 } from "./solver";

/** One sail as a block's options. */
export function sailSheetOptions(input: SailToGroundInput): CableNetSheetOptions {
  return optionPieces("sail", JSON.stringify(input));
}

/** The sail a block holds, solved now by the registered calc, or why not. */
export function solveSailBlock(model: ModelState, options: Readonly<Record<string, unknown>> | undefined, reads: string[] = []): SailToGround | { readonly refused: string } {
  const text = readOptionPieces(options ?? {}, "sail");
  if (text === null) return { refused: "This block holds no sail (option sail0)." };
  if (typeof text !== "string") return { refused: `${text.refused}.` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { refused: "The sail this block holds isn't readable JSON." };
  }
  const calc = activePackSet().items(CALC_POINT).find((c) => c.info.id === FABRIC_CALC.sailToGround);
  if (!calc) return { refused: `Add-on calc ${FABRIC_CALC.sailToGround} is not loaded in this model.` };
  const resolved = materializeSail(model, raw, reads);
  if ("refused" in resolved) return resolved;
  const res = calc.execute(resolved.input, { code: null, criteria: FALLBACK_CALC_CRITERIA, model });
  return res.ok ? (res.output.detail as SailToGround) : { refused: `Refused: ${res.reason}` };
}

export function sailUnits(model: ModelState) {
  const metric = unitSystemOf(model) === "metric";
  return {
    lengthUnit: metric ? "m" : "ft",
    forceUnit: metric ? "kN" : "kip",
    length: (m: number) => (metric ? m : m * M_TO_FT),
    force: (kN: number) => (metric ? kN : kN * KN_TO_KIP),
  } as const;
}

function sailSheetSpec(model: ModelState, g: SailToGround): CalcSheetSpec {
  const u = sailUnits(model);
  const force = (kN: number) => fmtNum(roundForCalc(u.force(kN), 3), 3);
  const most = (list: readonly number[]) => list.reduce((a, b) => Math.max(a, b), 0);
  const line = (key: string, label: string, kN: number, basis: string): CalcSheetInput => ({ key, label, unit: u.forceUnit, bind: { from: "typed", value: roundForCalc(u.force(kN), 3) }, basis });
  const place = (p: Vec3) => p.map((v) => fmtNum(u.length(v), 2)).join(", ");
  const what = { mast_foot: "Mast foot", stay: "Stay anchor", held: "Held by something else" } as const;
  return {
    template: FABRIC_SHEET.sailToGround,
    title: `Load case: ${g.load_case}`,
    inputs: [
      line("cable", "Most tension in a cable", most(g.net.tension_kN), `${g.net.branches.length} cables, balanced by force density`),
      line("mast", "Most compression in a mast", most(g.masts.map((m) => m.compression_kN)), "Pinned at both ends, so no bending"),
      line("stay", "Most tension in a stay", most(g.masts.flatMap((m) => m.stays.map((s) => s.tension_kN))), "A stay that would push is refused"),
      line("uplift", "Most uplift on the ground", most(g.ground.map((p) => p.force_kN[2])), "What a footing or ground anchor holds down"),
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: [{ section: "Schek (1974)", note: "Net by the force density method, then statics at the top of each mast. No load factors, buckling, self-weight, stretch or wind." }],
    // A table of its own, because a block's title replaces this sheet's.
    sections: [
      { title: "Every number here is from this one case", headers: ["Load case", "Case mark"], rows: [[g.load_case, g.case_mark]] },
      {
        title: "Masts and stays",
        headers: ["Mast", "Corner", `Length (${u.lengthUnit})`, `Compression (${u.forceUnit})`, `Stay 1 (${u.forceUnit})`, `Stay 2 (${u.forceUnit})`],
        rows: g.masts.map((m) => [m.id, m.corner, fmtNum(u.length(m.length_m), 3), force(m.compression_kN), ...[0, 1].map((i) => (m.stays[i] ? force(m.stays[i].tension_kN) : "—"))]),
      },
      {
        title: "Force on the ground",
        headers: ["Place", "What it is", `At x, y, z (${u.lengthUnit})`, `Fx (${u.forceUnit})`, `Fy (${u.forceUnit})`, `Fz (${u.forceUnit})`],
        rows: g.ground.map((p) => [p.label, what[p.kind], place(p.at_m), ...p.force_kN.map(force)]),
      },
      {
        title: "Shape and balance",
        headers: ["Check", "Result"],
        rows: [
          ["Shape", g.net.planar ? "WARNING: FLAT. The net has no curve to carry a load across it" : `Curved, ${fmtNum(u.length(g.net.outOfPlaneMax_m), 2)} ${u.lengthUnit} away from flat`],
          ["Forces, ground less loads", `${fmtResidual(u.force(g.maxForceError_kN))} ${u.forceUnit} left over`],
          ["Moments about the middle", `${fmtResidual(u.length(u.force(g.maxMomentError_kNm)))} ${u.forceUnit}·${u.lengthUnit} left over`],
        ],
      },
    ],
    result: { key: "uplift", label: `Most uplift (${u.forceUnit})` },
  };
}

export const FABRIC_SAIL_TO_GROUND_SHEET: CalcSheetTemplateRow = {
  id: FABRIC_SHEET.sailToGround,
  label: "Sail to ground",
  discipline: "structure",
  build(model, request) {
    const g = solveSailBlock(model, request.options);
    return "refused" in g ? g : sailSheetSpec(model, g);
  },
};
