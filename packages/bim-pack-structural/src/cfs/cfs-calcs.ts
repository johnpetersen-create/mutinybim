// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import type { z } from "zod";
import type { CalcIssue, CalcValue } from "../aci-concrete";
import { citeChecks, citeDemand } from "../calc-basis";
import { cautions, cite, editionValue } from "./cfs-cite";
import { cfsPrescriptiveSchema, checkCfsPrescriptive, type CfsPrescriptive, type CfsPrescriptiveInput } from "./cfs-prescriptive";
import { cfsStrapWallSchema, checkCfsStrapWall, type CfsStrapWallInput, type CfsStrapWallResult } from "./cfs-strap-wall";
import { cfsMemberSchema, cfsSelectSchema, checkCfsMember, selectCfsSection, type CfsCandidate, type CfsMemberInput, type CfsMemberResult, type CfsSelectInput } from "./cfs-member";

/** The member calculations and two older ones: check a member, rank a stated list of sections, check a strap-braced wall, and compare a building with the prescriptive standard's limits. */

export const CFS_REVIEW =
  "A design aid, not a finding of compliance. It checks one simply supported lipped C-section to AISI S100-16 (reaffirmed 2020) with Supplement 2 by the Effective Width Method. Compare the loads, material, bracing and results with the project's own calculations before relying on them.";
const DIRECT_REVIEW = CFS_REVIEW.replace("by the Effective Width Method", "by the Direct Strength Method where a check says so and by the Effective Width Method elsewhere, with elastic buckling stresses read from a catalog or stated");
export const CFS_NOT_CHECKED =
  "Not checked: twist together with an axial load or with bending both ways unless twist.combined asks for it, what stands behind the stated bracing, fire, corrosion, and connections. More spans, built-up members, headers, track, uplift, shear walls and strap-braced walls are their own calculations.";

const notChecked = (direct: unknown): CalcIssue[] => [direct ? DIRECT_REVIEW : CFS_REVIEW, CFS_NOT_CHECKED].map((message) => ({ severity: "info", message, cite: [] }));

export function runCfsMember(input: z.output<typeof cfsMemberSchema>): CalcOutput<CfsMemberResult | null> {
  const r = checkCfsMember(input);
  if ("refused" in r) {
    return {
      values: [{ key: "passes", label: "Every check made is within its limit", value: false, unit: null, cite: [] }, { key: "status", label: "Status", value: "not checked", unit: null, cite: [] }],
      steps: [], issues: [...notChecked(input.directStrength), { severity: "error", message: r.refused, cite: [] }], detail: null,
    };
  }
  const all = citeChecks(r.checks, cite);
  const governing = r.checks.find((c) => c.ratio !== null && c.ratio === r.worst);
  const values: CalcValue[] = [
    { key: "passes", label: "Every check that applies is made and within its limit", value: r.passes, unit: null, cite: all },
    { key: "status", label: "Status", value: r.passes ? "passes" : r.checks.some((c) => c.status === "over") ? "fails" : "incomplete", unit: null, cite: all },
    { key: "worst", label: "Largest ratio", value: r.worst === null ? "none" : Math.round(r.worst * 1000) / 1000, unit: r.worst === null ? null : "1", cite: citeChecks(governing ? [governing] : r.checks, cite) },
  ];
  for (const c of r.checks) {
    const digits = c.unit === "in" || c.unit === "1" ? 1000 : 1;
    const round = (v: number) => Math.round(v * digits) / digits;
    if (c.demand !== null) values.push({ key: `${c.key}_demand`, label: `${c.label}, demand`, value: round(c.demand), unit: c.unit, cite: citeDemand(c.unit, cite(c.clause)) });
    if (c.capacity !== null) values.push({ key: `${c.key}_capacity`, label: `${c.label}, ${c.unit === "in" ? "limit" : c.unit === "1" ? "limit" : "available strength"}`, value: round(c.capacity), unit: c.unit, cite: cite(c.clause) });
  }
  return {
    values,
    steps: r.checks.map((c) => ({ label: c.label, detail: `${c.ratio === null ? "not checked" : c.ratio.toFixed(3)}. ${c.how}`, cite: cite(c.clause) })),
    issues: [
      ...notChecked(input.directStrength),
      ...(r.shape.basis.lip === "convention" ? [{ severity: "info" as const, message: "The lip and bend radius are the trade's usual ones for this designation. Compare them with the supplier's.", cite: [] }] : []),
      ...cautions(r.checks),
      ...r.checks.flatMap((c): CalcIssue[] => (c.status === "over" ? [{ severity: "error", message: `${c.label} is at ${(c.ratio ?? 0).toFixed(2)}.`, cite: cite(c.clause) }] : c.status === "ok" ? [] : [{ severity: "warning", message: `${c.label} is not checked. ${c.how}`, cite: cite(c.clause) }])),
    ],
    detail: r,
  };
}

const MEMBER_EXAMPLE: CfsMemberInput = {
  designation: "600S162-54", fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 Grade 50",
  method: "ASD", lengthFt: 12, lyIn: 48, ltIn: 48, bracingSource: "SAMPLE: bridging at 48 in",
  axialLb: 1000, uniformPlf: 24, combination: "SAMPLE: D + 0.6W", loadSource: "SAMPLE: 1,000 lb dead, 30 psf wind at 16 in",
  service: { uniformPlf: 16.8, spanOver: 240, source: "SAMPLE: 0.42 of the wind load" },
  end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65, seat: { gapIn: 0.125, source: "SAMPLE: studs seated tight, S-900" } },
};

export const CFS_MEMBER_CALC = defineCalc({
  id: "struct.cfs_member", version: "1.7.0", domain: "struct", title: "Cold-formed steel member (AISI S100-16)",
  summary: "One lipped C-section stud, joist, rafter or header as a simply supported member: compression or tension, strong-axis bending, shear, their combinations, the web and the axial load at each end, a load at one place, and deflection. Local, distortional and global buckling are each worked out, with or without web punchouts. On request: the Direct Strength Method in place of the Effective Width Method, weak-axis bending and both ways at once, twist from load off the shear center, sheathing that braces the stud, and strength from cold work. ASD or LRFD. The engineer states the loads, material and bracing with their sources.",
  codeFamily: null, needsModel: false, input: cfsMemberSchema, example: MEMBER_EXAMPLE, run: (input) => runCfsMember(input),
});

const { designation: _designation, ...SELECT_MEMBER } = MEMBER_EXAMPLE;
const SELECT_EXAMPLE: CfsSelectInput = {
  member: SELECT_MEMBER,
  candidates: [{ designation: "600S162-33", fyKsi: 33 }, { designation: "600S162-43", fyKsi: 33 }, { designation: "600S162-54" }, { designation: "362S162-54" }],
};

export const CFS_SELECT_CALC = defineCalc({
  id: "struct.cfs_select", version: "1.8.0", domain: "struct", title: "Choose a cold-formed steel section (AISI S100-16)",
  summary: "Checks a stated list of lipped C-sections, or of a maker's products of them, with struct.cfs_member and lists them lightest first, each with its governing check or the reason it was rejected. A stated roll former rejects what it can't make. It proposes. It never changes the model or treats an unverified product as available.",
  codeFamily: null, needsModel: false, input: cfsSelectSchema, example: SELECT_EXAMPLE,
  run: (input): CalcOutput<readonly CfsCandidate[]> => {
    const rows = selectCfsSection(input);
    const best = rows[0]?.verdict === "fits" ? rows[0] : null;
    return {
      values: [
        { key: "lightest", label: "Lightest section that fits", value: best?.designation ?? "none", unit: null, cite: cite("Chapters E to H") },
        { key: "fits", label: "Sections that fit", value: rows.filter((r) => r.verdict === "fits").length, unit: "1", cite: cite("Chapters E to H") },
      ],
      steps: rows.map((r) => ({ label: r.designation, detail: `${r.verdict}${r.worst === null ? "" : `, ${r.worst.toFixed(3)} (${r.governs})`}. ${r.reason}`, cite: [] })),
      issues: [...notChecked(input.member.directStrength), ...rows.flatMap((r): CalcIssue[] => (r.verdict === "fits" && r.caution ? [{ severity: "warning", message: `${r.designation}: ${r.caution}`, cite: [] }] : [])), ...(best ? [] : [{ severity: "error" as const, message: "No stated section fits.", cite: [] }])],
      detail: rows,
    };
  },
});

const STRAP_EXAMPLE: CfsStrapWallInput = {
  basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 3000, combination: "SAMPLE: 1.2D + 1.0E", loadSource: "SAMPLE: lateral analysis",
  strap: { widthIn: 4, thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45, faces: 1, ry: 1.5, rt: 1.2, source: "SAMPLE: 43 mil, Grade 33; factors to be read from S400-15 Table A3.2-1" },
  strapEnd: { kind: "welded", availableLb: 10_000, source: "SAMPLE: detail 3/S-900" },
  chord: { designation: "600S162-68", count: 2, fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 Grade 50", gravityLb: 1500, leastGravityLb: 800, lyIn: 54, ltIn: 54, bracingSource: "SAMPLE: bridging at mid-height", end: { kind: "connector", source: "SAMPLE: hold-down each chord" } },
  holdDown: { availableLb: 9000, stretchIn: 0.1, source: "SAMPLE, from no maker" }, shearAnchorage: { availableLb: 8000, source: "SAMPLE: detail 5/S-900" },
  drift: { amplify: 3.5, limitIn: 2.7, source: "SAMPLE: 2.5% of story height" },
  sway: { kind: "included", source: "SAMPLE: second-order lateral analysis" },
};

const NOT_THERE = (needs: readonly string[]): CalcIssue[] => needs.map((message) => ({ severity: "info", message: `Not worked out here: ${message}`, cite: [] }));

export const CFS_STRAP_WALL_CALC = defineCalc({
  id: "struct.cfs_strap_wall", version: "1.6.0", domain: "struct", title: "Strap-braced cold-formed steel wall (AISI S400-15 or S400-20 E3, S240-15 or S240-20 B5.3)",
  summary: "One story of a wall braced by flat tension straps: strap yielding, the strap's ends, the chord studs, hold-down, track anchorage and drift. For seismic systems detailed to S400-15 everything but the strap holds the strap's expected strength, or the load with overstrength where that is less. Under S400-20 (edition 2020) the chords, hold-downs and track also hold the stated finish, and the strap's ends the strap alone. For wind and other systems it holds the stated load. Past 1.9 times as tall as long (past 2 outside S400, and at 2 under S240-20) it needs the top member and hold-down height, and works out the chords bending as a rigid frame. A seismic wall, and any wall under 2020, has to say whether its shear has the building's lean (P-Delta) in it, or give the B2 that multiplies it.",
  codeFamily: null, needsModel: false, input: cfsStrapWallSchema, example: STRAP_EXAMPLE,
  run: (input): CalcOutput<CfsStrapWallResult | null> => {
    const r = checkCfsStrapWall(input);
    if ("refused" in r) return { values: [{ key: "status", label: "Status", value: "not checked", unit: null, cite: [] }], steps: [], issues: [{ severity: "error", message: r.refused, cite: [] }], detail: null };
    // The strap's own strength sets most of these, so they rest on the clauses checked.
    const all = citeChecks(r.checks, cite);
    const lb = (key: string, label: string, v: number): CalcValue => ({ key, label, value: Math.round(v), unit: "lbf", cite: all });
    return {
      values: [
        { key: "status", label: "Status", value: r.passes ? "passes" : r.checks.some((c) => c.status === "over") ? "fails" : "incomplete", unit: null, cite: all },
        editionValue(input.basis === "seismic" ? "S400" : "S240", r),
        lb("strap_tension", r.expected ? "Strap tension its ends are designed for" : "Strap tension the rest is designed for", r.designTensionLb),
        ...(r.expected ? [
          <CalcValue>{ key: "expected_factor", label: "Expected strength over nominal", value: Math.round(r.expected.factor * 1000) / 1000, unit: "1", cite: cite("S400-20 E3.3.3") },
          { ...lb("wall_shear", "Shear the chords, hold-downs, track and collector are designed for", r.expected.wallShearLb), cite: cite("S400-20 B3") },
        ] : []), ...(r.sway?.kind === "factor" ? [{ ...lb("shear_with_lean", "Stated shear times B2", r.sway.shearLb), cite: cite("C1.2.1.1") }] : []), lb("chord_compression", "Chord compression", r.chordCompressionLb), lb("uplift", "Uplift at the hold-down", r.upliftLb),
        { key: "deflection", label: input.sway?.kind === "factor" ? "Deflection at the stated shear times B2" : "Deflection at the stated shear", value: Math.round(r.deflectionIn * 1000) / 1000, unit: "in", cite: all },
      ],
      steps: r.checks.map((c) => ({ label: c.label, detail: `${c.ratio === null ? c.status.replace("_", " ") : c.ratio.toFixed(3)}. ${c.how}`, cite: cite(c.clause) })),
      issues: [
        ...cautions(r.checks),
      ...r.checks.flatMap((c): CalcIssue[] => (c.status === "over" ? [{ severity: "error", message: `${c.label} is at ${(c.ratio ?? 0).toFixed(2)}.`, cite: cite(c.clause) }] : c.status === "ok" ? [] : [{ severity: "warning", message: `${c.label} is not checked. ${c.how}`, cite: cite(c.clause) }])),
        ...NOT_THERE(r.external),
      ],
      detail: r,
    };
  },
});

const PRESCRIPTIVE_EXAMPLE: CfsPrescriptiveInput = {
  stories: 2, storyHeightFt: 9, studLengthFt: 8, meanRoofHeightFt: 26, wind: { mph: 115, exposure: "B" }, groundSnowPsf: 25, seismicCategory: "B", floorDeadPsf: 10, floorLivePsf: 40, roofDeadPsf: 12, wallDeadPsf: 10, roofSlopePer12: 6,
  members: [{ member: "SAMPLE: first floor bearing studs", requiredMils: 43, providedMils: 54, source: "SAMPLE: the table for these loads, read by the engineer" }],
};

export const CFS_PRESCRIPTIVE_CALC = defineCalc({
  id: "struct.cfs_prescriptive", version: "1.1.0", domain: "struct", title: "Is a building inside AISI S230-19's prescriptive limits",
  summary: "Compares a building's height, stories, wind, snow, seismic category, loads and roof with the limits AISI S230-19 sets for its tables, the further limits for high seismic and high wind areas, and the thicknesses and joist, rafter and header spans the engineer read from those tables with what is framed. It names the lightest section long enough and lists what is still missing. Anything outside a limit calls for an engineered design. Anything unstated leaves it unsettled. It holds none of the standard's tables.",
  codeFamily: null, needsModel: false, input: cfsPrescriptiveSchema, example: PRESCRIPTIVE_EXAMPLE,
  run: (input): CalcOutput<CfsPrescriptive> => {
    const r = checkCfsPrescriptive(input);
    return {
      values: [{ key: "verdict", label: "Prescriptive standard", value: r.verdict, unit: null, cite: cite("S230-19 A1.1") }],
      steps: [...r.picks.map((p) => ({ label: `${p.member}: lightest section long enough`, detail: `${p.lightest ?? "none"}, from the lengths read from ${p.table}. Framed: ${p.provided ?? "not stated"}.`, cite: [] })), ...r.rows.map((x) => ({ label: x.item, detail: `${x.status.replace("_", " ")}. ${x.why}`, cite: x.clause === "as entered" ? [] : cite(`S230-19 ${x.clause}`) }))],
      issues: r.rows.flatMap((x): CalcIssue[] => (x.status === "outside" ? [{ severity: "error", message: `${x.item} is outside the standard's limits: ${x.why}.`, cite: [] }] : x.status === "not_stated" ? [{ severity: "warning", message: `${x.item} is not stated.`, cite: [] }] : [])),
      detail: r,
    };
  },
});
