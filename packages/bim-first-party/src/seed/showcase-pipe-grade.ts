// SPDX-License-Identifier: Apache-2.0
import { executeCommand, heightText, pipeInvertMm, type Command, type ModelState, type RunSegment } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, clear of the other demonstration corners.
const X0 = 760_000;
const Y0 = 560_000;

export const PIPE_GRADE_SYSTEM = "sys-p117-sanitary";
export const PIPE_GRADE_SHEET = "sheet-p117";
export const PIPE_GRADE_PLAN = "view-p117-pipe-grade";
export const PIPE_GRADE_NOTE = "note-p117-pipe-grade";
/** The branch: s1 from the sewer connection north 6 ft, an elbow, then s2 east 8 ft to a cap. */
export const PIPE_GRADE_RUN = "p117-san";
export const PIPE_GRADE_PIECES = [`${PIPE_GRADE_RUN}-s1`, `${PIPE_GRADE_RUN}-s2`] as const;
/** As found: 1/8 in. per ft. Previewed: 1/4 in. per ft with the sewer end held. */
export const PIPE_GRADE_FOUND_IN_PER_FT = 0.125;
export const PIPE_GRADE_IN_PER_FT = 0.25;
/** The sewer connection's centreline, 3 ft below Level 1. */
const SEWER_MM = Math.round(-3 * FT);

const SANITARY = { id: PIPE_GRADE_SYSTEM, kind: "sanitary" as const, name: "Sanitary (P-117 grade demo)" };
const sewer = pt(X0, Y0);
const corner = pt(X0, Y0 + 6 * FT);
const far = pt(X0 + 8 * FT, Y0 + 6 * FT);

/**
 * P-117 (#2326): a 4" PVC sanitary branch under Level 1, from a sewer connection north 6 ft, then east 8 ft to a
 * capped fixture stub, laid as found at 1/8 in. per ft. Synthetic, on its own system, far outside the campus and
 * hidden in every other view.
 */
export function showcasePipeGradeRuns(): readonly Command[] {
  return [{
    type: "route_run", idPrefix: PIPE_GRADE_RUN, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 4 * IN, material: "pvc" },
    system: SANITARY, elevationMm: SEWER_MM, slopeInPerFt: PIPE_GRADE_FOUND_IN_PER_FT, flow: "against_points", points: [sewer, corner, far], capEnd: true,
  }, {
    // Just upstream of the horizontal change of direction, measured from the elbow.
    type: "place_run_accessory", accessoryId: "p117-cleanout", segmentId: PIPE_GRADE_PIECES[1], atMm: 600, family: "dwv.cleanout_wye",
  }];
}

/**
 * The grade `routes.slope({ segments: PIPE_GRADE_PIECES, slope: 1/4 in per ft, toward: "start" })` would send:
 * one `set_slope` per piece, in drain order, the drainage end of each held. What `plumbing.previewPipeGrade` runs.
 */
export function pipeGradeCommands(): readonly Command[] {
  return PIPE_GRADE_PIECES.map((segmentId): Command => ({ type: "set_slope", segmentId, inPerFt: PIPE_GRADE_IN_PER_FT, keep: "downstream", flow: "toward_start" }));
}

export interface PipeGradeRow { readonly segmentId: string; readonly end: "start" | "end"; readonly beforeMm: number; readonly afterMm: number; readonly beforeFt: number; readonly afterFt: number }

/** The invert at each end of each piece, before and after the grade, on a copy of the model (nothing is applied). */
export function pipeGradeInverts(model: ModelState): readonly PipeGradeRow[] {
  let after = model;
  for (const command of pipeGradeCommands()) {
    const r = executeCommand(after, command);
    if (!r.ok) throw new Error(`showcase: P-117 grade preview refused: ${r.error.message}`);
    after = r.model;
  }
  const invert = (m: ModelState, id: string, end: "start" | "end") => {
    const seg = m.elements[id] as RunSegment;
    if (seg?.kind !== "run_segment" || seg.size.shape !== "pipe") throw new Error(`showcase: ${id} should be a pipe`);
    const mm = pipeInvertMm(m.elements, seg, end);
    if (mm === null) throw new Error(`showcase: ${id} has no listed bore`);
    return mm;
  };
  const feet = (mm: number) => Math.round((mm / FT) * 100) / 100;
  return PIPE_GRADE_PIECES.flatMap((id) => (["start", "end"] as const).map((end) => {
    const beforeMm = invert(model, id, end), afterMm = invert(after, id, end);
    return { segmentId: id, end, beforeMm, afterMm, beforeFt: feet(beforeMm), afterFt: feet(afterMm) };
  }));
}

const ft = (v: number) => `${v.toFixed(2)}'`;

/** The sheet, its plan, the live tags and the note quoting the preview. Run after `showcasePipeGradeRuns`. */
export function showcasePipeGradeSheet(model: ModelState): readonly Command[] {
  const groupId = "group-p117-pipe-grade";
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId === PIPE_GRADE_SYSTEM)
    .map((el) => el.id);
  const rows = pipeGradeInverts(model);
  const row = (id: string, end: "start" | "end") => {
    const found = rows.find((r) => r.segmentId === id && r.end === end);
    if (!found) throw new Error(`showcase: no P-117 invert for ${id} ${end}`);
    return found;
  };
  const [s1, s2] = PIPE_GRADE_PIECES;
  const fixed = row(s1, "start");
  const free = row(s2, "end");
  const line = (label: string, r: PipeGradeRow, mark: string) => ({ runs: [{ text: `${label}: invert ${ft(r.beforeFt)} before, ${ft(r.afterFt)} after${mark} (${heightText(r.beforeMm, "metric")} to ${heightText(r.afterMm, "metric")})` }] });
  return [
    { type: "create_group", groupId, name: "P-117 Pipe Grade With A Fixed End", description: "A sanitary branch whose grade is previewed with its sewer end held; shown only on P-117.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: PIPE_GRADE_PLAN,
      name: "Sanitary branch to the sewer connection",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 6 * FT, Y0 - 3 * FT), max: pt(X0 + 12 * FT, Y0 + 10 * FT) },
      props: { level: "Level 1", discipline: "plumbing", scale: 12, viewBottomMm: Math.round(-4 * FT), viewDepthMm: Math.round(1 * FT), showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    // Live: size, slope and the invert at both ends, read from each piece as it stands.
    ...[
      { id: "s1", element: s1, at: pt(X0 - 4.5 * FT, Y0 + 3 * FT) },
      { id: "s2", element: s2, at: pt(X0 + 4 * FT, Y0 + 8.5 * FT) },
    ].map(({ id, element, at }): Command => ({
      type: "add_drawing_item", itemId: `tag-p117-${id}`, ownerId: PIPE_GRADE_PLAN, shape: "tag", points: [at],
      tag: { elementId: element, template: "fields", fields: ["pipe.size", "pipe.slope", "pipe.invert_start", "pipe.invert_end"], leader: true, anchorT: 0.5, mask: true },
    })),
    { type: "create_sheet", sheetId: PIPE_GRADE_SHEET, number: "P-117", name: "PIPE GRADE WITH A FIXED END", discipline: "plumbing", group: "Plumbing", sortOrder: 617 },
    { type: "place_viewport", viewportId: "vp-p117-pipe-grade", sheetId: PIPE_GRADE_SHEET, viewId: PIPE_GRADE_PLAN, center: { x: 380, y: 327 }, scale: 12 },
    {
      type: "create_text_note",
      itemId: PIPE_GRADE_NOTE,
      ownerId: PIPE_GRADE_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: INVERTS BEFORE AND AFTER A GRADE WITH ONE END HELD (PLAN BELOW)", bold: true }] },
        { runs: [{ text: "A 4\" (DN100) PVC sanitary branch below Level 1 runs 6 ft (1.83 m) north from the sewer connection, then 8 ft (2.44 m) east to a capped fixture stub. It is laid as found at 1/8 in. per ft (1.04%). The tags read the size, slope and invert at both ends of each piece as it stands. The fixed end is the open end at the sewer connection (south); the free end is the cap (east)." }] },
        { runs: [{ text: "Preview of a 1/4 in. per ft (2.08%) grade with the sewer end held (plumbing.previewPipeGrade, the same options as routes.slope). Elevations are above the project's zero, the invert half the listed bore below the centreline:" }] },
        line(`Sewer end of ${s1} (FIXED)`, fixed, ", held"),
        line(`Corner, ${s1} end`, row(s1, "end"), ""),
        line(`Corner, ${s2} start`, row(s2, "start"), ""),
        line(`Cap end of ${s2} (free)`, free, ""),
        { runs: [{ text: "The preview changes nothing. routes.slope with the same options makes the grade, and the cap rides along with the free end. It refuses pieces that don't meet end to end. A pipe with no listed bore gets no invert. The pipe-grade-chain script demonstrates both calls." }] },
      ],
    },
  ];
}
