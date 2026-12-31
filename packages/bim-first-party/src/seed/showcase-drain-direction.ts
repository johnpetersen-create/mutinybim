// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, PartTypeDefinition } from "@permitzip/bim-kernel";

// P-163 (#412): two synthetic tanks away from the campus, their drains drawn from opposite ends, that fell back to the tanks.
const FT = 304.8;
const X0 = 1_400_000;
const Y0 = 1_560_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
export const DRAIN_DIRECTION_SYSTEM = "sys-p163-drain";
const GROUP = "group-p163-drain-direction";
const SHEET = "sheet-p163";
const VIEW = "view-p163-drain-direction";
const EIGHTH = 0.125;
const pvc4 = { shape: "pipe", nominalMm: 101.6, material: "pvc" } as const;
const base = { type: "route_run", levelId: "L1", domain: "pipe", size: pvc4, system: { id: DRAIN_DIRECTION_SYSTEM, kind: "sanitary", name: "Synthetic tank drains (P-163)" }, slopeInPerFt: EIGHTH } as const;
const TANK: PartTypeDefinition = {
  familyName: "Synthetic tank", typeName: "3 ft, drain on one side", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [],
  connectors: [{ id: "drain", label: "Drain", domain: "pipe", systemKind: "sanitary", position: [1.5 * FT, 0, FT], direction: [1, 0, 0], shape: "round", diameter: 101.6, flowDirection: "out" }],
  geometry: [{ kind: "box", center: [0, 0, 1.5 * FT], size: [3 * FT, 3 * FT, 3 * FT] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [3 * FT, 3 * FT] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "demo" },
};
/** Each tank and its drain, and which end of that drain is at the tank. */
const DRAINS = [{ id: "p163-a", y: 8, tankEnd: "start" }, { id: "p163-b", y: 0, tankEnd: "end" }] as const;

export function showcaseDrainDirectionRuns(): readonly Command[] {
  return DRAINS.flatMap(({ id, y, tankEnd }): Command[] => {
    const port = { kind: "part", partId: `${id}-tank`, connectorId: "drain" } as const;
    const points = [at(1.5, y), at(18, y)];
    return [
      { type: "place_part", partId: `${id}-tank`, typeId: "p163:tank@1", partType: TANK, levelId: "L1", position: at(0, y), offsetMm: 0, rotationDeg: 0, mark: `P-163${id.slice(-1).toUpperCase()}` },
      { ...base, idPrefix: id, elevationMm: FT, ...(tankEnd === "start" ? { flow: "with_points" as const, from: port, points } : { flow: "against_points" as const, to: port, points: points.reverse() }) },
      // As found: the right grade, but falling back to the tank.
      { type: "set_slope", segmentId: `${id}-s1`, inPerFt: EIGHTH, flow: tankEnd === "start" ? "toward_start" : "toward_end" },
    ];
  });
}

/** The fix: the same grade, with no direction given. Each turns round to run away from its tank. */
export function showcaseDrainDirectionFix(): readonly Command[] {
  return DRAINS.map(({ id }): Command => ({ type: "set_slope", segmentId: `${id}-s1`, inPerFt: EIGHTH }));
}

export function showcaseDrainDirectionSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((e) => ((e.kind === "run_segment" || e.kind === "run_fitting") && e.systemId === DRAIN_DIRECTION_SYSTEM) || (e.kind === "part" && e.typeId === "p163:tank@1")).map((e) => e.id);
  for (const { id, tankEnd } of DRAINS) {
    const s = model.elements[`${id}-s1`];
    if (s?.kind !== "run_segment" || (tankEnd === "start" ? s.end.z >= s.start.z : s.start.z >= s.end.z)) throw new Error(`P-163: ${id} should fall away from its tank`);
  }
  return [
    { type: "create_group", groupId: GROUP, name: "P-163 Synthetic tank drains", description: "Separate synthetic drains; shown only on P-163.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: GROUP },
    { type: "create_view", viewId: VIEW, name: "Drains turned to run away from their tanks", viewType: "floor_plan", crop: { min: at(-4, -4), max: at(24, 13) },
      props: { level: "Level 1", discipline: "plumbing", scale: 24, showLineCodes: false, groupDisplay: { [GROUP]: "show" } } },
    ...DRAINS.map((tag): Command => ({
      type: "add_drawing_item", itemId: `tag-${tag.id}`, ownerId: VIEW, shape: "tag", points: [at(10, tag.y + 2.5)],
      tag: { elementId: `${tag.id}-s1`, template: "fields", fields: ["pipe.size", "pipe.slope"], leader: true, anchorT: 0.5, mask: true },
    })),
    // Place the live inverts under their physical ends even when the pipe was
    // drawn backwards. The slope magnitude alone cannot show which way it runs.
    ...DRAINS.flatMap(({ id, y, tankEnd }) => (["start", "end"] as const).map((end): Command => ({
      type: "add_drawing_item", itemId: `tag-${id}-invert-${end}`, ownerId: VIEW, shape: "tag",
      points: [at(end === tankEnd ? 4 : 16, y - 2)],
      tag: { elementId: `${id}-s1`, template: "fields", fields: [`pipe.invert_${end}`], leader: true, anchorT: end === "start" ? 0 : 1, mask: true },
    }))),
    { type: "create_sheet", sheetId: SHEET, number: "P-163", name: "DRAIN DIRECTION", discipline: "plumbing", group: "Plumbing", sortOrder: 663 },
    { type: "place_viewport", viewportId: "vp-p163-drain-direction", sheetId: SHEET, viewId: VIEW, center: { x: 380, y: 300 }, scale: 24 },
    { type: "create_text_note", itemId: "note-p163-drain-direction", ownerId: SHEET, at: { x: 45, y: 55 }, width: 480,
      paragraphs: [
        { runs: [{ text: "A DRAIN RUNS THE WAY IT IS CONNECTED", bold: true }] },
        { runs: [{ text: 'Both drains were graded 1/8" per ft back to their tanks, one drawn from the tank and one toward it. Setting the same 1/8" again, with no direction given, turned both round: the end at the tank held and the far end dropped.' }] },
        { runs: [{ text: "The lower tags show pipe inverts at each end. If the connections disagree, choose a direction. If neither gives a direction, check the existing fall before grading. Try the drain-direction script on these sample pieces." }] },
      ] },
  ];
}
