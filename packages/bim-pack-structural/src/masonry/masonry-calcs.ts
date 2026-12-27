// SPDX-License-Identifier: Apache-2.0
import type { z } from "zod";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import type { CalcIssue, CalcValue } from "../aci-concrete";
import { citeChecks, citeDemand } from "../calc-basis";
import {
  checkMasonryLintelAllowable, checkMasonryShearWallAllowable, checkMasonryWallAllowable, masonryLintelAllowableSchema, masonryShearWallAllowableSchema, masonryWallAllowableSchema,
  type MasonryLintelAllowableInput, type MasonryShearWallAllowableInput, type MasonryWallAllowableInput,
} from "./masonry-allowable";
import { checkMasonryAnchor, masonryAnchorSchema, type MasonryAnchorInput } from "./masonry-anchors";
import { checkMasonryFootingDowels, masonryFootingDowelSchema, type MasonryFootingDowelInput } from "./masonry-foundation";
import { checkMasonryJunction, masonryJunctionSchema, type MasonryJunctionInput } from "./masonry-junction";
import {
  checkMasonryLintel, checkMasonryShearWall, checkMasonryWall, masonryLintelSchema, masonryShearWallSchema, masonryWallSchema,
  type MasonryLintelInput, type MasonryResult, type MasonryShearWallInput, type MasonryWallInput,
} from "./masonry-strength";
import { checkMasonryPlainWall, masonryPlainWallSchema, type MasonryPlainWallInput } from "./masonry-unreinforced";

export const MASONRY_NOT_CHECKED = "Not checked: movement joints, veneer and its ties, a precast lintel's own strength, the plate over anchor bolts, diaphragm connections, the footing's own strength, second-order effects in plane, and construction tolerances. Each calculation covers only what its title says.";

/** Any of the checks as calc output: strength and serviceability first, detailing after. */
function output(r: MasonryResult | { readonly refused: string }): CalcOutput<MasonryResult | null> {
  const cite = (clause: string): CalcValue["cite"] => {
    const m = /^(TMS 402|ACI 318)-(\d\d) (.*)$/.exec(clause);
    return m ? [{ source: "design_criteria", code: m[1] ?? "", edition: `20${m[2] ?? ""}`, clause: m[3] ?? "", detail: "", text: clause }] : [];
  };
  if ("refused" in r) return { values: [{ key: "status", label: "Status", value: "not covered", unit: null, cite: [] }], steps: [], issues: [{ severity: "error", message: r.refused, cite: [] }], detail: null };
  const governing = r.checks.find((c) => c.ratio !== null && c.ratio === r.worst);
  const values: CalcValue[] = [
    { key: "status", label: "Status", value: r.passes ? "passes" : r.checks.some((c) => c.status === "over") ? "fails" : "incomplete", unit: null, cite: citeChecks(r.checks, cite) },
    { key: "worst", label: "Largest ratio", value: r.worst === null ? "none" : Math.round(r.worst * 1000) / 1000, unit: r.worst === null ? null : "1", cite: citeChecks(governing ? [governing] : r.checks, cite) },
  ];
  const round = (n: number, unit: string) => { const k = ["in", "in2", "1"].includes(unit) ? 10_000 : 1; return Math.round(n * k) / k; };
  for (const c of r.checks) {
    if (c.demand !== null) values.push({ key: `${c.key}_demand`, label: `${c.label}, demand`, value: round(c.demand, c.unit), unit: c.unit, cite: citeDemand(c.unit, cite(c.clause)) });
    if (c.capacity !== null) values.push({ key: `${c.key}_capacity`, label: `${c.label}, ${c.group === "strength" ? "design strength" : "limit"}`, value: round(c.capacity, c.unit), unit: c.unit, cite: citeChecks([c], cite) });
  }
  return {
    values,
    steps: r.checks.map((c) => ({ label: c.group === "detailing" ? `Detailing: ${c.label}` : c.label, detail: `${c.ratio === null ? c.status === "over" ? "fails" : "not checked" : c.ratio.toFixed(3)}. ${c.how}`, cite: cite(c.clause) })),
    issues: [
      { severity: "info", message: MASONRY_NOT_CHECKED, cite: [] },
      ...r.checks.flatMap((c): CalcIssue[] => (c.status === "ok" ? [] : [{ severity: c.status === "over" ? "error" : "warning", message: c.status === "over" ? `${c.label} is not met.` : `${c.label} is not checked. ${c.how}`, cite: cite(c.clause) }])),
    ],
    detail: r,
  };
}

const unit = { nominalThicknessIn: 8 as const, faceShellIn: 1.25, webIn: 1, source: "SAMPLE: unit data sheet", status: "unverified" as const };
const material = { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 84, source: "SAMPLE: stated by the engineer" };
const words = { combination: "SAMPLE: 0.9D + 1.0W", loadSource: "SAMPLE: stated by the engineer" };

const WALL_EXAMPLE: MasonryWallInput = {
  unit, material, grout: "partial", bar: 5, spacingIn: 32, lapIn: 24, heightFt: 16, axialPlf: 700, eccentricityIn: 1, wallPsf: 45, transversePsf: 25, ductilityAxialPlf: 1100,
  service: { axialPlf: 700, wallPsf: 50, transversePsf: 15 }, ends: "pinned", ...words,
};
const SHEAR_EXAMPLE: MasonryShearWallInput = {
  unit, material, grout: "partial", lengthIn: 120, heightFt: 10, bars: [4, 28, 60, 92, 116].map((atIn) => ({ atIn, size: 5 })), horizontal: { size: 5, count: 2, spacingIn: 48 },
  axialLb: 9000, shearLb: 9000, momentLbFt: 90_000, ductilityAxialLb: 10_000, type: "ordinary", frictionMu: 0.7, ...words,
};
const LINTEL_EXAMPLE: MasonryLintelInput = {
  unit, material, clearSpanIn: 72, depthIn: 15.625, barDepthIn: 12.5, bar: 5, count: 1, bearingIn: 7.625, uniformPlf: 900, lateralSupportIn: 72, service: { uniformPlf: 620, spanOver: 600 }, ...words,
};

const about = "Strength design of reinforced concrete masonry. The engineer states units, strengths, bars and factored loads with their sources. Detailing limits are listed apart from strength.";
const calc = <S extends z.ZodType>(id: string, title: string, summary: string, input: S, example: z.input<S>, run: (i: z.output<S>) => MasonryResult | { readonly refused: string }, note = about) =>
  defineCalc({ id, version: "1.0.0", domain: "struct", title, summary: `${summary} ${note}`, codeFamily: null, needsModel: false, input, example, run: (i) => output(run(i)) });

export const MASONRY_WALL_CALC = calc("struct.masonry_wall", "Reinforced masonry wall out of plane (TMS 402)", "One foot of a wall pinned top and bottom: axial load with slenderness, bending with the axial load acting on the deflected shape, shear, most reinforcement and service deflection.", masonryWallSchema, WALL_EXAMPLE, checkMasonryWall);
export const MASONRY_SHEAR_WALL_CALC = calc("struct.masonry_shear_wall", "Reinforced masonry shear wall (TMS 402)", "One rectangular segment loaded along its length: bending with axial load over every bar, shear, sliding at the base, most reinforcement, and the prescriptive bars of the wall type declared.", masonryShearWallSchema, SHEAR_EXAMPLE, checkMasonryShearWall);
export const MASONRY_LINTEL_CALC = calc("struct.masonry_lintel", "Reinforced masonry lintel (TMS 402)", "A grouted lintel on simple supports: bending, shear with or without stirrups, bearing, least and most reinforcement, deflection, bearing length and lateral support. No arching is assumed.", masonryLintelSchema, LINTEL_EXAMPLE, checkMasonryLintel);

const { ductilityAxialPlf: _w, service: _s, ...wallOf } = WALL_EXAMPLE;
const { ductilityAxialLb: _d, ...shearOf } = SHEAR_EXAMPLE;
const SERVICE = { loads: "service" as const, combination: "SAMPLE: D + 0.6W" };
const WALL_ASD: MasonryWallAllowableInput = { ...wallOf, transversePsf: 15, ...SERVICE };
const SHEAR_ASD: MasonryShearWallAllowableInput = { ...shearOf, shearLb: 5500, momentLbFt: 45_000, ...SERVICE };
const LINTEL_ASD: MasonryLintelAllowableInput = { ...LINTEL_EXAMPLE, uniformPlf: 620, ...SERVICE };
const ANCHOR_EXAMPLE: MasonryAnchorInput = {
  method: "strength", loads: "factored", fmPsi: 2000, type: "headed", diameterIn: 0.5, fyPsi: 36_000, embedIn: 7, thicknessIn: 7.625, groutWidthIn: 5.125, groutedDepthIn: 8, spacingLeftIn: 48, endLeftIn: 58, endRightIn: 10,
  tensionLb: 1200, alongLb: 800, acrossLb: 400, ...words,
};
const DOWEL_EXAMPLE: MasonryFootingDowelInput = {
  dowel: 5, hooked: true, fyPsi: 60_000, fcPsi: 4000, embedIn: 9, thicknessIn: 14, coverIn: 3, spacingIn: 32, edgeIn: 12, hookRoomIn: 24, bearing: { axialPlf: 1450, areaIn2: 40 },
  shear: { shearPlf: 125, dowelIn2PerFt: 0.116, areaIn2: 40, fmPsi: 2000 }, bars: { modeled: 6, clashes: [] }, source: "SAMPLE: stated by the engineer",
};
const PLAIN_EXAMPLE: MasonryPlainWallInput = { method: "allowable", loads: "service", unit, grout: "solid", fmPsi: 2000, tensionPsi: 60, tensionSource: "SAMPLE: the edition's table, row read by the engineer", heightFt: 10, wall: { axialPlf: 900, eccentricityIn: 0.5, wallPsf: 78, transversePsf: 15 }, combination: "SAMPLE: D + 0.6W", loadSource: words.loadSource };
const JUNCTION_EXAMPLE: MasonryJunctionInput = { unit, material, grout: "solid", heightIn: 120, beamsAtIn: [36, 76, 116], bar: 5, count: 2, legIn: 30, shearLb: 20_000, ...words };

const inputs = "The engineer states every size, strength and load with its source.";
export const MASONRY_ANCHOR_CALC = calc("struct.masonry_anchor", "Anchor bolt in grouted masonry (TMS 402)", "One headed or bent bolt in the grouted top of a wall, by strength or allowable stress design: masonry breakout in tension and shear, pullout, crushing, pryout, steel, tension and shear together, and embedment.", masonryAnchorSchema, ANCHOR_EXAMPLE, checkMasonryAnchor, inputs);
export const MASONRY_FOOTING_DOWEL_CALC = calc("struct.masonry_footing_dowels", "Masonry wall dowels in a footing (ACI 318-19)", "Room over the cover, straight or hooked development in tension, development in compression, bearing, shear across the joint, and clashes with the footing's bars.", masonryFootingDowelSchema, DOWEL_EXAMPLE, checkMasonryFootingDowels, inputs);
export const MASONRY_JUNCTION_CALC = calc("struct.masonry_junction", "Intersecting masonry walls (TMS 402)", "Bond beams across the junction of two walls that work together: their spacing, bars and development, and the factored shear along the junction by strength design.", masonryJunctionSchema, JUNCTION_EXAMPLE, checkMasonryJunction, inputs);
export const MASONRY_PLAIN_WALL_CALC = calc("struct.masonry_plain_wall", "Unreinforced masonry wall (TMS 402)", "A foot of wall across its plane or a segment along it, uncracked, by allowable stress (8.2) or strength (9.2). The engineer reads the tension it may take from the edition's table.", masonryPlainWallSchema, PLAIN_EXAMPLE, checkMasonryPlainWall, inputs);
const elastic = "Allowable stress design under service loads, on a cracked section that stays elastic. The engineer states units, strengths, bars and loads with their sources.";
export const MASONRY_WALL_ALLOWABLE_CALC = calc("struct.masonry_wall_allowable", "Reinforced masonry wall out of plane, allowable stress (TMS 402)", "One foot of a wall pinned top and bottom: axial load with slenderness, stresses in the masonry and bars, and shear.", masonryWallAllowableSchema, WALL_ASD, ({ loads: _l, ...i }) => checkMasonryWallAllowable(i), elastic);
export const MASONRY_SHEAR_WALL_ALLOWABLE_CALC = calc("struct.masonry_shear_wall_allowable", "Reinforced masonry shear wall, allowable stress (TMS 402)", "One segment loaded along its length: stresses under bending with axial load, shear, sliding, and the prescriptive bars of the wall type declared.", masonryShearWallAllowableSchema, SHEAR_ASD, ({ loads: _l, ...i }) => checkMasonryShearWallAllowable(i), elastic);
export const MASONRY_LINTEL_ALLOWABLE_CALC = calc("struct.masonry_lintel_allowable", "Reinforced masonry lintel, allowable stress (TMS 402)", "A grouted lintel on simple supports: stresses in bending, shear without stirrups, bearing, deflection and support.", masonryLintelAllowableSchema, LINTEL_ASD, ({ loads: _l, ...i }) => checkMasonryLintelAllowable(i), elastic);

/** In the order they are registered. */
export const MASONRY_CALCS = [MASONRY_WALL_CALC, MASONRY_SHEAR_WALL_CALC, MASONRY_LINTEL_CALC, MASONRY_WALL_ALLOWABLE_CALC, MASONRY_SHEAR_WALL_ALLOWABLE_CALC, MASONRY_LINTEL_ALLOWABLE_CALC, MASONRY_PLAIN_WALL_CALC, MASONRY_ANCHOR_CALC, MASONRY_FOOTING_DOWEL_CALC, MASONRY_JUNCTION_CALC] as const;
