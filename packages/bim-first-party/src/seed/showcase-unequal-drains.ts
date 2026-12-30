// SPDX-License-Identifier: Apache-2.0
import { sizeLabel, type Command, type ModelState } from "@permitzip/bim-kernel";

// P-153 (#383): a synthetic 1½ in. drain away from the campus that grows to 3 in. just above where a 3 in. drain joins it.
const FT = 304.8;
const at = (x: number, y: number) => ({ x: 1_520_000 + x * FT, y: 1_480_000 + y * FT });
export const UNEQUAL_DRAINS_SYSTEM = "sys-p153-unequal";
export const UNEQUAL_DRAINS_GROUP = "group-p153-unequal";
const SHEET = "sheet-p153";
const VIEW = "view-p153-unequal";
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * 25.4, material: "pvc" as const });

export function showcaseUnequalDrainsRuns(): readonly Command[] {
  const base = { type: "route_run", levelId: "L1", domain: "pipe", system: { id: UNEQUAL_DRAINS_SYSTEM, kind: "sanitary", name: "Synthetic unequal drains (P-153)" }, slopeInPerFt: 0.25, flow: "with_points" } as const;
  return [
    { ...base, idPrefix: "p153-upper", size: pvc(1.5), elevationMm: 8 * FT, points: [at(0, 0), at(36, 0)] },
    { type: "resize_stretch", idPrefix: "p153-lower", segmentIds: ["p153-upper-s1"], fromMm: 16 * FT, size: pvc(3) },
    { ...base, idPrefix: "p153-branch", size: pvc(3), points: [at(24, 10), at(24, 0)], to: { kind: "run_branch", segmentId: "p153-lower-s1" } },
  ];
}

export function showcaseUnequalDrainsSheet(model: ModelState): readonly Command[] {
  const own = Object.values(model.elements).filter((e) => (e.kind === "run_segment" || e.kind === "run_fitting") && e.systemId === UNEQUAL_DRAINS_SYSTEM);
  const size = (id: string): string => {
    const e = model.elements[id];
    if (e?.kind !== "run_segment") throw new Error(`P-153: no ${id}`);
    return sizeLabel(e.size);
  };
  return [
    { type: "create_group", groupId: UNEQUAL_DRAINS_GROUP, name: "P-153 Synthetic unequal drains", description: "Separate synthetic drains; shown only on P-153.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: own.map((e) => e.id), groupId: UNEQUAL_DRAINS_GROUP },
    { type: "create_view", viewId: VIEW, name: "A 3 in. drain joining a 1½ in. drain", viewType: "floor_plan", crop: { min: at(-3, -5), max: at(40, 14) },
      props: { level: "Level 1", discipline: "plumbing", scale: 48, detailLevel: "fine", showLineCodes: false, groupDisplay: { [UNEQUAL_DRAINS_GROUP]: "show" } } },
    { type: "create_sheet", sheetId: SHEET, number: "P-153", name: "UNEQUAL DRAIN SIZES", discipline: "plumbing", group: "Plumbing", sortOrder: 653 },
    { type: "place_viewport", viewportId: "vp-p153-unequal", sheetId: SHEET, viewId: VIEW, center: { x: 380, y: 300 }, scale: 48 },
    { type: "create_text_note", itemId: "note-p153-unequal", ownerId: SHEET, at: { x: 45, y: 55 }, width: 480,
      paragraphs: [
        { runs: [{ text: "A DRAIN NEVER GETS SMALLER DOWNSTREAM", bold: true }] },
        { runs: [{ text: `The drain starts at ${size("p153-upper-s1")} on the left and falls to the right. It becomes ${size("p153-lower-s1")} at a reducer before the ${size("p153-branch-s1")} drain joins it from above.` }] },
        { runs: [{ text: `Joining the ${size("p153-branch-s1")} drain to the ${size("p153-upper-s1")} pipe is refused, and the refusal says to enlarge that pipe from the join down. The unequal-drain-sizes script does it. These are synthetic pieces: no load was sized, and this is not a complete drainage system.` }] },
      ] },
  ];
}
