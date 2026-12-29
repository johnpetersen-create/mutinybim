// SPDX-License-Identifier: Apache-2.0
import { executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { planCadSurveyRegrade, reviewCadUtilityRevision } from "@permitzip/bim-pack-civil";
import { PIPE_GROUND_PIPE, PIPE_GROUND_SHEET, PIPE_GROUND_SURFACE, pipeGroundRead } from "./showcase-pipe-ground";

export const CAD_REVISION_BEFORE = "underlay-c303-survey-rev-a";
export const CAD_REVISION_AFTER = "underlay-c303-survey-rev-b";
export const CAD_REVISION_NOTE = "note-c303-cad-revision";
export const CAD_REVISION_LAYER = "SAN-C303";
/** The re-shot drops the downstream invert by this much. */
export const CAD_REVISION_DROP_MM = 40;

type Line3 = readonly [number, number, number, number, number, number, number];

function pipeEnds(model: ModelState) {
  const pipe = model.elements[PIPE_GROUND_PIPE];
  if (pipe?.kind !== "run_segment") throw new Error("showcase: C-303 pipe missing");
  return pipe;
}

/** Two synthetic DXF survey revisions of the C-303 sewer, in metres with heights on 3D lines, linked hidden on Level 1. */
export function showcaseCadRevisionDrawings(model: ModelState): readonly Command[] {
  const level = model.elements["L1"];
  if (level?.kind !== "level") throw new Error("showcase: Level 1 missing");
  const pipe = pipeEnds(model);
  // The saved inverts at the pipe's ends (the first and last ground-profile stations), rounded to the millimetre a survey reports.
  const { pipe: profile } = pipeGroundRead(model);
  const first = profile.samples[0];
  const last = profile.samples[profile.samples.length - 1];
  if (!first || !last) throw new Error("showcase: C-303 read no stations");
  const saved = [first.invertMm, last.invertMm] as const;
  const metres = (mm: number) => Math.round(mm) / 1000;
  const [sx, sy, ex, ey] = [pipe.start.x / 1000, pipe.start.y / 1000, pipe.end.x / 1000, pipe.end.y / 1000];
  const shotA: Line3 = [sx, sy, metres(saved[0]), ex, ey, metres(saved[1]), 0];
  // Revision B is drawn from the downstream manhole, 40 mm lower there, and adds a water line on its own layer.
  const shotB: Line3 = [ex, ey, metres(saved[1] - CAD_REVISION_DROP_MM), sx, sy, metres(saved[0]), 0];
  const water: Line3 = [sx, sy + 1.5, -0.9, ex, ey + 1.5, -0.9, 1];
  const link = (underlayId: string, name: string, lines: readonly Line3[]): Command[] => [
    {
      type: "place_underlay", underlayId, levelId: "L1",
      source: { format: "dxf", provider: "local.cad", ref: `showcase/${name}`, name },
      // Survey heights are elevations: the drawing's plane sits at elevation 0.
      placement: { kind: "level", levelId: "L1", ...(level.elevationMm ? { elevationOffsetMm: -level.elevationMm } : {}) },
      displayMode: "background", colorMode: "halftone", opacityPct: 50,
      calibration: { method: "cad_units", unit: "m" },
      vectors: {
        cadUnit: "m",
        layers: [{ name: CAD_REVISION_LAYER, color: "#16a34a", visible: true }, { name: "W-NEW", color: "#2563eb", visible: true }],
        segments: [],
        segments3d: lines,
        bounds: { minX: sx, minY: sy, maxX: ex, maxY: ey + 1.5, minZ: -2, maxZ: 0 },
      },
    },
    { type: "edit_underlay", underlayId, hidden: true },
  ] as Command[];
  return [
    ...link(CAD_REVISION_BEFORE, "C-303_sewer_survey_rev_A_synthetic.dxf", [shotA]),
    ...link(CAD_REVISION_AFTER, "C-303_sewer_survey_rev_B_synthetic.dxf", [shotB, water]),
  ];
}

/** What `civil.reviewCadUtilityRevision` returns for the C-303 sewer between the two linked revisions. */
export function cadRevisionRead(model: ModelState) {
  const out = reviewCadUtilityRevision(model, {
    beforeId: CAD_REVISION_BEFORE, afterId: CAD_REVISION_AFTER, surfaceId: PIPE_GROUND_SURFACE, unit: "m",
    bindings: [{ segmentId: PIPE_GROUND_PIPE, layer: CAD_REVISION_LAYER, z: "invert" }],
  });
  const row = out.rows[0];
  if (row?.state !== "read" || row.before.state !== "read" || row.after.state !== "read" || !row.revisionInvertShiftMm) {
    throw new Error("showcase: C-303 survey revision not read");
  }
  return { out, row, before: row.before, after: row.after, shift: row.revisionInvertShiftMm };
}

const m3 = (mm: number) => (mm / 1000).toFixed(3);
const pct = (slope: number) => `${(slope * 100).toFixed(2)}%`;

/** A note on C-303 quoting the review of the sewer between the two linked survey revisions. Run after the drawings are linked. */
export function showcaseCadRevisionNote(model: ModelState): readonly Command[] {
  const { out, row, before, after, shift } = cadRevisionRead(model);
  const cover = (c: readonly [number | null, number | null]) => c.map((v) => (v === null ? "no ground" : `${m3(v)} m`)).join(" and ");
  return [{
    type: "create_text_note",
    itemId: CAD_REVISION_NOTE,
    ownerId: PIPE_GROUND_SHEET,
    at: { x: 45, y: 520 },
    width: 640,
    paragraphs: [
      { runs: [{ text: "SHOWCASE: A REVISED SURVEY OF THIS SEWER, COMPARED WITH THE SAVED PIPE (A READ; NOTHING CHANGED)", bold: true }] },
      { runs: [{ text: `Two synthetic DXF survey revisions are linked, hidden: ${out.before.name} and ${out.after.name}, in metres, one 3D line on layer ${row.layer} each. civil.reviewCadUtilityRevision matched each line's ends to the pipe's start and end${after.reversed ? "; revision B is drawn from the downstream end and was turned round" : ""}.` }] },
      { runs: [{ text: `Saved inverts ${m3(row.saved.invertsMm[0])} m and ${m3(row.saved.invertsMm[1])} m (${pct(row.saved.slope)}). Revision A: ${m3(before.invertsMm[0])} m and ${m3(before.invertsMm[1])} m (${pct(before.slope)}). Revision B: ${m3(after.invertsMm[0])} m and ${m3(after.invertsMm[1])} m (${pct(after.slope)}).` }] },
      { runs: [{ text: `From A to B the invert moves ${shift[0].toFixed(0)} mm upstream and ${shift[1].toFixed(0)} mm downstream. Plan shift from the saved pipe in B: ${after.planShiftMm[0].toFixed(0)} mm and ${after.planShiftMm[1].toFixed(0)} mm. Cover in B at the two ends only: ${cover(after.endCoverMm)}.` }] },
      { runs: [{ text: "The new water line in revision B is on another layer and is not bound, so it is not read. No connection is inferred from the drawings. The cad-utility-revision script runs the same review." }] },
    ],
  }];
}

export const CAD_REGRADE_NOTE = "note-c303-cad-regrade";

/** What `civil.regradeToCadSurvey` plans for the C-303 sewer against revision B, and the pipe after that re-grade, on a copy of the model. */
export function cadRegradeRead(model: ModelState) {
  const plan = planCadSurveyRegrade(model, {
    drawingId: CAD_REVISION_AFTER, unit: "m", segmentId: PIPE_GROUND_PIPE, layer: CAD_REVISION_LAYER, z: "invert",
  });
  if (plan.state !== "regrade") throw new Error(`showcase: C-303 re-grade not planned: ${plan.message}`);
  // The same set_slope routes.slope makes for this plan, run on a copy: the saved pipe stays as it is, so the review above still compares with it.
  const graded = executeCommand(model, {
    type: "set_slope", segmentId: PIPE_GROUND_PIPE, inPerFt: Math.round((plan.fallMm / plan.planLengthMm) * 12 * 1e6) / 1e6,
    keep: plan.keep, flow: plan.downstream === "end" ? "toward_end" : "toward_start",
  });
  if (!graded.ok) throw new Error(`showcase: C-303 re-grade failed: ${graded.error.message}`);
  const { after } = cadRevisionRead(graded.model);
  return { plan, after: after.invertShiftMm, pipe: graded.model.elements[PIPE_GROUND_PIPE] };
}

/** A note on C-303 quoting the re-grade of the sewer to revision B: which end is held and where the other lands. Previewed, not applied. */
export function showcaseCadRegradeNote(model: ModelState): readonly Command[] {
  const { plan, after } = cadRegradeRead(model);
  const moving = plan.hold === "start" ? "downstream" : "upstream";
  return [{
    type: "create_text_note",
    itemId: CAD_REGRADE_NOTE,
    ownerId: PIPE_GROUND_SHEET,
    at: { x: 45, y: 552 },
    width: 640,
    paragraphs: [
      { runs: [{ text: "SHOWCASE: RE-GRADE THIS SEWER TO REVISION B (PREVIEWED, NOT APPLIED HERE)", bold: true }] },
      { runs: [{ text: `civil.regradeToCadSurvey holds the ${plan.hold === "start" ? "upstream" : "downstream"} end, whose surveyed invert is within ${plan.toleranceMm} mm of the saved ${m3(plan.savedInvertsMm[plan.hold === "start" ? 0 : 1])} m, and grades the pipe with routes.slope so its ${moving} end moves ${plan.invertShiftMm[plan.hold === "start" ? 1 : 0].toFixed(1)} mm to the surveyed ${m3(plan.targetInvertsMm[plan.hold === "start" ? 1 : 0])} m. The slope goes from ${pct(plan.savedSlope)} to ${pct(-plan.fallMm / plan.planLengthMm)}; the pipe keeps its plan position.` }] },
      { runs: [{ text: `Run on a copy of this model, the review then reads ${(after[0] || 0).toFixed(1)} mm and ${(after[1] || 0).toFixed(1)} mm from revision B at the two ends (the held end was already within ${plan.toleranceMm} mm). One pipe at a time, through the script preview and approval. The cad-survey-regrade script makes the same re-grade.` }] },
    ],
  }];
}
