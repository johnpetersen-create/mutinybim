// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import type { z } from "zod";
import type { CalcIssue, CalcValue } from "../aci-concrete";
import { cfsBuiltUpColumnSchema, cfsHeaderSchema, checkBuiltUpColumn, checkCfsHeader, type CfsBuiltUpColumnInput, type CfsHeaderInput, type CfsBuiltUpColumn, type CfsHeader } from "./cfs-built-up";
import type { CfsCheck } from "./cfs-check";
import { citeChecks, FROM_STATED_LOADS } from "../calc-basis";
import { cautions, cite, editionValue } from "./cfs-cite";
import { cfsBracingSchema, checkCfsBracing, type CfsBracingInput, type CfsBracingResult } from "./cfs-bracing";
import { cfsBearingSchema, checkCfsBearing, type CfsBearingInput, type CfsBearingResult } from "./cfs-stiffener";
import { cfsConnectorSchema, checkCfsConnector, type CfsConnectorInput, type CfsConnectorResult } from "./cfs-connector";
import { cfsShearWallSchema, checkCfsShearWall, type CfsShearWallInput, type CfsShearWallResult } from "./cfs-shear-wall";
import { cfsSpansSchema, checkCfsSpans, type CfsSpansInput, type CfsSpansResult } from "./cfs-spans";
import { cfsTrackSchema, cfsUpliftSchema, checkCfsTrack, checkCfsUplift, type CfsTrackInput, type CfsUpliftInput, type CfsTrackResult, type CfsUplift } from "./cfs-track";

/** The cold-formed steel calculations past one simply supported member. */

interface Checked { readonly checks: readonly CfsCheck[]; readonly passes: boolean; readonly external?: readonly string[] }
type Of<R> = CalcOutput<R | null>;

function report<R extends Checked>(r: R | { readonly refused: string }, review: string, more: (r: R) => CalcValue[]): Of<R> {
  const aid: CalcIssue = { severity: "info", message: review, cite: [] };
  if ("refused" in r) return { values: [{ key: "status", label: "Status", value: "not checked", unit: null, cite: [] }], steps: [], issues: [aid, { severity: "error", message: r.refused, cite: [] }], detail: null };
  const worst = r.checks.reduce<CfsCheck | null>((big, c) => ((c.ratio ?? -1) > (big?.ratio ?? -1) ? c : big), null);
  return {
    values: [
      { key: "status", label: "Status", value: r.passes ? "passes" : r.checks.some((c) => c.status === "over") ? "fails" : "incomplete", unit: null, cite: citeChecks(r.checks, cite) },
      { key: "worst", label: `Largest ratio${worst ? `, ${worst.label.toLowerCase()}` : ""}`, value: worst?.ratio == null ? "none" : Math.round(worst.ratio * 1000) / 1000, unit: worst?.ratio == null ? null : "1", cite: citeChecks(worst ? [worst] : r.checks, cite) },
      ...more(r),
    ],
    steps: r.checks.map((c) => ({ label: c.label, detail: `${c.ratio === null ? c.status.replace("_", " ") : c.ratio.toFixed(3)}. ${c.how}`, cite: cite(c.clause) })),
    issues: [
      aid,
      ...cautions(r.checks),
      ...r.checks.flatMap((c): CalcIssue[] => (c.status === "over" ? [{ severity: "error", message: `${c.label} is at ${(c.ratio ?? 0).toFixed(2)}.`, cite: cite(c.clause) }] : c.status === "ok" ? [] : [{ severity: "warning", message: `${c.label} is not checked. ${c.how}`, cite: cite(c.clause) }])),
      ...(r.external ?? []).map((message): CalcIssue => ({ severity: "info", message: `Not worked out here: ${message}`, cite: [] })),
    ],
    detail: r,
  };
}
const lb = (key: string, label: string, v: number): CalcValue => ({ key, label, value: Math.round(v), unit: "lbf", cite: FROM_STATED_LOADS });
const AID = "A design aid, not a finding of compliance. Compare the loads, material, stated strengths and results with the project's own calculations before relying on them.";
const steel = { fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 Grade 50", method: "ASD" as const, combination: "SAMPLE: D + L", loadSource: "SAMPLE" };

const SPANS_EXAMPLE: CfsSpansInput = {
  ...steel, designation: "1000S162-54", spansFt: [12, 14], rightOverhangFt: 2, bearingIn: [1.5, 3.5, 3.5], steadyPlf: 13.3, patternPlf: 53.3,
  braces: { topIn: "held", bottomIn: 48, source: "SAMPLE: sheathed floor, bottom flange blocked at 4 ft" }, freeEndHeld: true, service: { steadyPlf: 0, patternPlf: 53.3, spanOver: 480, source: "SAMPLE: L/480 live" },
};
export const CFS_SPANS_CALC = defineCalc({
  id: "struct.cfs_spans", version: "1.2.0", domain: "struct", title: "Cold-formed steel over several supports (AISI S100-16)",
  summary: "One lipped C-section joist, girt or stud over up to six spans with overhangs at either end: moments both ways, shear, the web at every support, each with the moment there, uplift at a support, and deflection. Live load is placed on every combination of spans. Rigid supports, one section throughout, and no moment redistribution.",
  codeFamily: null, needsModel: false, input: cfsSpansSchema, example: SPANS_EXAMPLE,
  run: (input: z.output<typeof cfsSpansSchema>) => report<CfsSpansResult>(checkCfsSpans(input), AID, (r): CalcValue[] => [
    { key: "sagging", label: "Largest sagging moment", value: Math.round(r.momentsLbFt.sagging), unit: "lbf.ft", cite: FROM_STATED_LOADS }, { key: "hogging", label: "Largest hogging moment", value: Math.round(r.momentsLbFt.hogging), unit: "lbf.ft", cite: FROM_STATED_LOADS },
    ...r.reactions.map((x, i) => lb(`reaction_${i + 1}`, `Most on support ${i + 1}, at ${x.atFt.toFixed(1)} ft`, x.mostLb)),
  ]),
});

const COLUMN_EXAMPLE: CfsBuiltUpColumnInput = {
  ...steel, designation: "600S162-54", heightFt: 9, lyIn: 54, ltIn: 54, bracingSource: "SAMPLE: bridging at mid-height", axialLb: 9000,
  fasteners: { spacingIn: 12, availableLb: 900, source: "SAMPLE: two No. 10 screws, from no maker" }, ends: { kind: "seated", gapIn: 0.0625, source: "SAMPLE: both studs tight in the track over concrete" },
};
export const CFS_BUILT_UP_COLUMN_CALC = defineCalc({
  id: "struct.cfs_built_up_column", version: "1.2.0", domain: "struct", title: "Two studs back to back as a column (AISI S100-16 I1.2)",
  summary: "Two equal lipped C-sections with their webs together. They count as one section only where the fasteners' spacing and strength and the tied ends meet I1.2, with the slenderness it adjusts. Otherwise the pair is two studs side by side, and the result says why.",
  codeFamily: null, needsModel: false, input: cfsBuiltUpColumnSchema, example: COLUMN_EXAMPLE,
  run: (input: z.output<typeof cfsBuiltUpColumnSchema>) => report<CfsBuiltUpColumn>(checkBuiltUpColumn(input), AID, (r): CalcValue[] => [{ key: "acts", label: "The pair acts", value: r.acts, unit: null, cite: cite("I1.2") }, ...r.why.slice(0, 1).map((w): CalcValue => ({ key: "why", label: "Why", value: w, unit: null, cite: cite("I1.2") }))]),
});

const HEADER_EXAMPLE: CfsHeaderInput = {
  ...steel, designation: "1000S162-97", assembly: "box", detail: "SAMPLE: detail 4/S-900", spanFt: 6.25, uniformPlf: 900, bearingIn: 1.5, concentrated: { loadLb: 1200, lengthIn: 1.625 }, topTrack: { thicknessIn: 0.0566, flangeIn: 1.25, flanges: "down_over_header" },
  service: { uniformPlf: 600, spanOver: 360, source: "SAMPLE" },
};
export const CFS_HEADER_CALC = defineCalc({
  id: "struct.cfs_header", version: "1.2.0", domain: "struct", title: "Box or back-to-back steel header (AISI S240-15 or S240-20 B3.3)",
  summary: "Two C-sections assembled as a box or back to back, as the standard's figures show: bending without lateral buckling, shear, the webs under bearings and concentrated loads with the help B3.3.2 gives a box header's track, the fasteners that join the pair, and deflection. The rules are the same in both editions of S240; edition says which one is cited.",
  codeFamily: null, needsModel: false, input: cfsHeaderSchema, example: HEADER_EXAMPLE,
  run: (input: z.output<typeof cfsHeaderSchema>) => report<CfsHeader>(checkCfsHeader(input), AID, (r): CalcValue[] => [lb("end_reaction", "Load at each end", r.endReactionLb)]),
});

const TRACK_EXAMPLE: CfsTrackInput = { ...steel, designation: "600T150-54", use: "between_studs", spanIn: 16, points: [{ atIn: 5, loadLb: 250 }] };
export const CFS_TRACK_CALC = defineCalc({
  id: "struct.cfs_track", version: "1.1.0", domain: "struct", title: "Track in bending (AISI S100-16, S240-15 or S240-20)",
  summary: "A track bent by a load that lands between two studs, by studs that pull between its anchors, or across an opening by load on the wall. Weak-axis and strong-axis bending of the plain channel with local and lateral buckling, shear, and both together. A load within 3/4 in of a stud's center is in line and bends nothing.",
  codeFamily: null, needsModel: false, input: cfsTrackSchema, example: TRACK_EXAMPLE,
  run: (input: z.output<typeof cfsTrackSchema>) => report<CfsTrackResult>(checkCfsTrack(input), AID, (r): CalcValue[] => [lb("reaction", "Most on one support", r.reactionLb), { key: "moment", label: "Moment under the load", value: Math.round(r.momentsLbFt.underLoad), unit: "lbf.ft", cite: FROM_STATED_LOADS }]),
});

const UPLIFT_EXAMPLE: CfsUpliftInput = {
  method: "ASD", combination: "SAMPLE: 0.6D + 0.6W", loadSource: "SAMPLE", materialSource: "SAMPLE: ASTM A1003", upliftLb: 220, stud: { designation: "600S162-54", fyKsi: 50, fuKsi: 65 }, track: { designation: "600T150-54", fyKsi: 50, fuKsi: 65 },
  screws: { size: "No. 10", diameterIn: 0.19, nominalShearLb: 1400, count: 2, source: "SAMPLE, from no maker", edgeIn: 0.6 }, base: { kind: "track", anchorSpacingIn: 32, studSpacingIn: 16, offAnchorIn: 6, anchorLb: 1500, source: "SAMPLE: detail 5/S-900, least of anchor, concrete and washer" },
};
export const CFS_UPLIFT_CALC = defineCalc({
  id: "struct.cfs_uplift", version: "1.0.0", domain: "struct", title: "Uplift through a steel stud to its anchor (AISI S100-16)",
  summary: "Follows the net uplift on one stud down to what holds the wall: screws from track to stud (tilting, bearing, their own shear, tear-out), the stud's flanges at the screws, the stud, then either the bottom track bending between its anchors and the anchor, or a hold-down on the stud. Every link has to pass.",
  codeFamily: null, needsModel: false, input: cfsUpliftSchema, example: UPLIFT_EXAMPLE,
  run: (input: z.output<typeof cfsUpliftSchema>) => report<CfsUplift>(checkCfsUplift(input), AID, (r): CalcValue[] => [lb("anchor", "Pull on the anchor", r.anchorLb)]),
});

const SHEAR_EXAMPLE: CfsShearWallInput = {
  basis: "other", method: "ASD", heightFt: 9, lengthFt: 6, shearLb: 1800, combination: "SAMPLE: 0.6D + 0.6W", loadSource: "SAMPLE: lateral analysis",
  sheathing: { material: "wood", nominalPlf: 1000, table: { document: "SAMPLE, not a standard's value", table: "SAMPLE table", row: "SAMPLE row: panel, screw, 6 in edges", maxAspect: 2, minMils: 33 }, blocked: true, edgeScrewIn: 6, stiffness: { thicknessIn: 0.4375, panel: "osb", gKsi: 200, source: "SAMPLE" }, detail: "SAMPLE: detail 6/S-900" },
  framing: { stud: "362S162-54", track: "362T150-54", fyKsi: 50, spacingIn: 24 },
  chord: { designation: "362S162-54", count: 2, fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE", gravityLb: 600, leastGravityLb: 300, lyIn: 54, ltIn: 54, bracingSource: "SAMPLE", end: { kind: "connector", source: "SAMPLE: hold-down each chord" } },
  holdDown: { availableLb: 4000, stretchIn: 0.1, source: "SAMPLE, from no maker" }, shearAnchorage: { availableLb: 2500, source: "SAMPLE" }, collector: { share: 0.5, availableLb: 1500, source: "SAMPLE" }, drift: { amplify: 1, limitIn: 0.54, source: "SAMPLE: height over 200" },
};
export const CFS_SHEAR_WALL_CALC = defineCalc({
  id: "struct.cfs_shear_wall", version: "1.3.0", domain: "struct", title: "Sheathed steel shear wall (AISI S400-15 or S400-20 E1, E2, E6; S240-15 or S240-20 B5.2)",
  summary: "One story of a Type I or Type II wall sheathed with wood panels, steel sheet, gypsum or fiberboard. The engineer types the nominal strength in with its document, table, row and limits. Checks the row's framing, shape and spacing limits, wall shear, chords, hold-downs, track anchorage, collector and, for blocked Type I walls of wood or steel, drift. Seismic walls hold the wall's expected strength. Under S400-20 (edition 2020) that comes from the stated finish, for wood and steel sheet, and is 1.5 times nominal for gypsum and fiberboard. Under 2020 every wall also has to say whether its shear has the building's lean (P-Delta) in it, or give the B2 that multiplies it. Type II is limited to wood and steel, with its opening factor worked out.",
  codeFamily: null, needsModel: false, input: cfsShearWallSchema, example: SHEAR_EXAMPLE,
  run: (input: z.output<typeof cfsShearWallSchema>) => report<CfsShearWallResult>(checkCfsShearWall(input), AID, (r): CalcValue[] => [
    editionValue(input.basis === "seismic" ? "S400" : "S240", r),
    lb("nominal", "Nominal shear strength", r.nominalLb), ...(r.expected ? [<CalcValue>{ key: "expected_factor", label: "Expected strength over nominal", value: Math.round(r.expected.factor * 1000) / 1000, unit: "1", cite: cite(`S400-20 ${input.sheathing.material === "steel" ? "E2" : "E1"}.3.3`) }] : []), ...(r.sway?.kind === "factor" ? [{ ...lb("shear_with_lean", "Stated shear times B2", r.sway.shearLb), cite: cite("C1.2.1.1") }] : []), lb("design_shear", "Shear the chords and hold-downs are designed for", r.designShearLb), lb("chord_compression", "Chord compression", r.chordCompressionLb), lb("uplift", "Uplift at the hold-down", r.upliftLb),
    ...(r.openingFactor < 1 ? [<CalcValue>{ key: "opening_factor", label: "Factor for openings", value: Math.round(r.openingFactor * 1000) / 1000, unit: "1", cite: cite(`S400-${r.edition.slice(2)} C-E1.3.1.2`) }] : []),
    ...(r.deflectionIn === null ? [] : [<CalcValue>{ key: "deflection", label: "Deflection at the stated shear", value: Math.round(r.deflectionIn * 1000) / 1000, unit: "in", cite: citeChecks(r.checks, cite) }]),
  ]),
});

const CONNECTOR_EXAMPLE: CfsConnectorInput = {
  method: "ASD", combination: "SAMPLE: D + L", loadSource: "SAMPLE: joist reaction", demand: { downLb: 900, alongLb: 100 },
  product: {
    kind: "clip", name: "SAMPLE clip, from no maker", document: "SAMPLE: project calculation C-4", evidence: "calculated", method: "ASD", strengths: { downLb: 1800, upLb: 700, alongLb: 500 },
    limits: { substrate: "steel", memberMils: 54, memberFuKsi: 65, supportMils: 54, memberScrews: { size: "No. 10", count: 4 }, supportScrews: { size: "No. 10", count: 4 }, edgeIn: 0.5, gapIn: 0.125 },
  },
  installed: { substrate: "steel", memberMils: 54, memberFuKsi: 65, supportMils: 68, memberScrews: { size: "No. 10", count: 4 }, supportScrews: { size: "No. 10", count: 4 }, edgeIn: 0.6, gapIn: 0.0625, source: "SAMPLE: detail 3/S-900" },
};
export const CFS_CONNECTOR_CALC = defineCalc({
  id: "struct.cfs_connector", version: "1.1.0", domain: "struct", title: "Connector on cold-formed steel, by its document's strengths",
  summary: "One clip, hanger, strap, bridging connector, hold-down or anchor. Its strengths are typed in with the document they come from and what that document gives them for: what it fastens to, thickness and strength of the steel, screws, edges, spacing, embedment and gap. Each limit is compared with what is built, and past any of them, or with no evidence, no strength is used. Loads two ways are added. No product or strength is supplied.",
  codeFamily: null, needsModel: false, input: cfsConnectorSchema, example: CONNECTOR_EXAMPLE,
  run: (input: z.output<typeof cfsConnectorSchema>) => report<CfsConnectorResult>(checkCfsConnector(input), AID, () => []),
});

const BRACING_EXAMPLE: CfsBracingInput = {
  designation: "1000S200-68", method: "ASD", combination: "SAMPLE: D + L", loadSource: "SAMPLE: floor load on a girder with no deck on it", rule: "both_flanges", lengthFt: 16, bracesFt: [4, 8, 12], uniformPlf: 120, points: [{ atFt: 6, loadLb: 400 }],
  brace: { kind: "SAMPLE: 800S162-43 blocking clipped at both ends", strengthLb: 900, connectionLb: 700, membersPerAnchor: 2, anchorLb: 800, holds: true, source: "SAMPLE: detail 7/S-900" },
};
export const CFS_BRACING_CALC = defineCalc({
  id: "struct.cfs_bracing", version: "1.0.0", domain: "struct", title: "What a brace of a steel member has to hold (AISI S100-16 C2; S240-15 or S240-20 B2.6, B3.4.1, B4.5)",
  summary: "The force at each flange of a lipped C-section at every brace along it, from its load off the shear center, loads at places, load across it and compression, with the stiffness compression asks for. Each is compared with the brace's own strength, its connection, its stiffness and the place a line of braces is anchored. Whatever is not stated is left open, because a piece that is only drawn braces nothing.",
  codeFamily: null, needsModel: false, input: cfsBracingSchema, example: BRACING_EXAMPLE,
  run: (input: z.output<typeof cfsBracingSchema>) => report<CfsBracingResult>(checkCfsBracing(input), AID, (r): CalcValue[] => [
    lb("force", "Most a brace holds at a flange", r.forceLb), ...(r.gatheredLb === null ? [] : [lb("gathered", "Gathered at the anchorage", r.gatheredLb)]),
    ...(r.stiffnessLbPerIn > 0 ? [<CalcValue>{ key: "stiffness", label: "Stiffness needed", value: Math.round(r.stiffnessLbPerIn), unit: "lbf/in", cite: cite("C2.3") }] : []),
  ]),
});

const BEARING_EXAMPLE: CfsBearingInput = {
  ...steel, designation: "1000S162-54", loadLb: 2600, bearingIn: 3.5, endIn: 0, oppositeIn: 0,
  stiffener: { designation: "362S162-43", fyKsi: 33, lengthIn: 9.75, fasteners: 4, firstFastenerIn: 1.5, fullBearing: true, source: "SAMPLE: detail 8/S-900" },
};
export const CFS_BEARING_CALC = defineCalc({
  id: "struct.cfs_bearing", version: "1.0.0", domain: "struct", title: "A steel member's web at one bearing, bare or stiffened (AISI S100-16 F5, G5; S240-15 or S240-20 B2.5.1)",
  summary: "One bearing on a lipped C-section: which of the four web crippling cases it is, from how far it is from the member's end and from the nearest load across from it, and the bare web's strength. With a piece of stud or track fastened to the web, its strength with that stiffener, or a joist's end with a clip angle to its rim track. A stiffener no rule covers is said to be so and never counted.",
  codeFamily: null, needsModel: false, input: cfsBearingSchema, example: BEARING_EXAMPLE,
  run: (input: z.output<typeof cfsBearingSchema>) => report<CfsBearingResult>(checkCfsBearing(input), AID, (r): CalcValue[] => [
    { key: "case", label: "Bearing case", value: r.at.replaceAll("-", " "), unit: null, cite: cite("G5") }, ...(r.bareLb === null ? [] : [<CalcValue>{ key: "bare", label: "Bare web, nominal", value: Math.round(r.bareLb), unit: "lbf", cite: cite("G5") }]),
  ]),
});

export const CFS_SYSTEM_CALCS = [CFS_SPANS_CALC, CFS_BUILT_UP_COLUMN_CALC, CFS_HEADER_CALC, CFS_TRACK_CALC, CFS_UPLIFT_CALC, CFS_SHEAR_WALL_CALC, CFS_CONNECTOR_CALC, CFS_BRACING_CALC, CFS_BEARING_CALC] as const;
