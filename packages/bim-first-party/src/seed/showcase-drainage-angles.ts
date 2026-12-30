// SPDX-License-Identifier: Apache-2.0
import { pipeTakeoffs, type Command, type ModelState } from "@permitzip/bim-kernel";

// P-151 (#382): one synthetic trunk away from the campus, joined through a 45° wye and through a wye after a 22½° bend, and a run with a 45° bend off a 30° leg.
const FT = 304.8;
const X0 = 1_400_000;
const Y0 = 1_480_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
const polar = (o: { readonly x: number; readonly y: number }, feet: number, deg: number) => ({ x: o.x + feet * FT * Math.cos((deg * Math.PI) / 180), y: o.y + feet * FT * Math.sin((deg * Math.PI) / 180) });
export const DRAINAGE_ANGLES_SYSTEM = "sys-p151-angles";
export const DRAINAGE_ANGLES_GROUP = "group-p151-angles";
const SHEET = "sheet-p151";
const VIEW = "view-p151-angles";
const HEIGHT = 8 * FT;
/** 1/4" per ft along the 20 ft from the trunk's high end to where a branch joins. */
const FALL_PER_FT = 6.35;

const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * 25.4, material: "pvc" as const });
const base = { type: "route_run", levelId: "L1", domain: "pipe", system: { id: DRAINAGE_ANGLES_SYSTEM, kind: "sanitary", name: "Synthetic angled drains (P-151)" }, slopeInPerFt: 0.25, flow: "with_points" } as const;

export function showcaseDrainageAnglesRuns(): readonly Command[] {
  const wyeAt = at(10, 0);
  const bentAt = at(26, 0);
  const bend = polar(bentAt, 5, 135);
  const turn = polar(at(2, -14), 8, 30);
  return [
    { ...base, idPrefix: "p151-main", size: pvc(4), elevationMm: HEIGHT, points: [at(0, 0), at(36, 0)] },
    { ...base, idPrefix: "p151-wye", size: pvc(2), elevationMm: HEIGHT - 10 * FALL_PER_FT + 9 * FALL_PER_FT, points: [polar(wyeAt, 9, 135), wyeAt], to: { kind: "run_branch", segmentId: "p151-main-s1" } },
    { ...base, idPrefix: "p151-bend", size: pvc(2), elevationMm: HEIGHT - 26 * FALL_PER_FT + 9 * FALL_PER_FT, points: [polar(bend, 4, 112.5), bend, bentAt], to: { kind: "run_branch", segmentId: "p151-main-s1" } },
    { ...base, idPrefix: "p151-turn", size: pvc(2), elevationMm: HEIGHT, points: [at(2, -14), turn, polar(turn, 6, -15)] },
  ];
}

/** The angles on the sheet are read from the fittings the router placed. */
export function showcaseDrainageAnglesSheet(model: ModelState): readonly Command[] {
  const own = Object.values(model.elements).filter((e) => (e.kind === "run_segment" || e.kind === "run_fitting") && e.systemId === DRAINAGE_ANGLES_SYSTEM);
  const angleOf = (prefix: string, family: string): number => {
    const f = own.find((e) => e.kind === "run_fitting" && e.id.startsWith(prefix) && e.family === family);
    const deg = f?.kind === "run_fitting" ? (f.angleDeg ?? f.host?.angleDeg) : undefined;
    if (deg === undefined) throw new Error(`P-151: no ${family} on ${prefix}`);
    return deg;
  };
  const wye = angleOf("p151-wye", "dwv.wye");
  const bend = angleOf("p151-bend", "dwv.sixteenth_bend");
  angleOf("p151-bend", "dwv.wye");
  const turn = angleOf("p151-turn", "dwv.eighth_bend");
  const made = pipeTakeoffs("sanitary", pvc(2)).map((t) => t.angleDeg).join(" and ");
  return [
    { type: "create_group", groupId: DRAINAGE_ANGLES_GROUP, name: "P-151 Synthetic angled drains", description: "Separate synthetic drains; shown only on P-151.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: own.map((e) => e.id), groupId: DRAINAGE_ANGLES_GROUP },
    { type: "create_view", viewId: VIEW, name: "Drain takeoffs and bends", viewType: "floor_plan", crop: { min: at(-3, -18), max: at(40, 14) },
      props: { level: "Level 1", discipline: "plumbing", scale: 48, showLineCodes: false, groupDisplay: { [DRAINAGE_ANGLES_GROUP]: "show" } } },
    { type: "create_sheet", sheetId: SHEET, number: "P-151", name: "DRAINAGE TAKEOFF ANGLES", discipline: "plumbing", group: "Plumbing", sortOrder: 651 },
    { type: "place_viewport", viewportId: "vp-p151-angles", sheetId: SHEET, viewId: VIEW, center: { x: 380, y: 300 }, scale: 48 },
    { type: "create_text_note", itemId: "note-p151-angles", ownerId: SHEET, at: { x: 45, y: 55 }, width: 480,
      paragraphs: [
        { runs: [{ text: "DRAIN ANGLES COME FROM THE FITTINGS", bold: true }] },
        { runs: [{ text: `1. The left branch runs straight into a ${wye}° wye: no elbow. 2. The right branch reaches the same kind of wye through one ${bend}° bend. 3. Below, a pipe at 30° turns ${turn}° in one bend, onto a heading only that bend reaches.` }] },
        { runs: [{ text: `A 2" PVC drain here leaves its trunk at ${made} degrees. Any other angle is refused with those choices. Run the drainage-angles script to list the ways in with routes.branchOptions. These are synthetic pieces, not a complete drainage system.` }] },
      ] },
  ];
}
