// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { ARTICULATED_YARD_RECORDS } from "./showcase-articulated-yard.recorded";

const sheetId = "sheet-g473-articulated-yard";
const viewId = "view-g473-articulated-yard";
const groupId = "group-g473-articulated-yard";
const origin = { x: 96_000, y: 780_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });
type Rect = readonly [number, number, number, number];

/** The start-pose parts use exactly the declared rectangular body footprints.
 * The proof is recorded from the script; this seed layer runs no Moves checks. */
function rectangularPart(name: string, rects: readonly { rect: Rect; x: number; color: string }[]): PartTypeDefinition {
  const boxes = rects.map(({ rect: [l, r, b, t], x, color }) => ({
    center: [x + (l + r) / 2, (b + t) / 2, 125] as [number, number, number],
    size: [r - l, t - b, 250] as [number, number, number], material: color,
  }));
  return partDefinition("Declared articulated yard", {
    typeName: name, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: boxes.map(box => ({ kind: "box", ...box })),
    symbol: boxes.map(({ center: [x, y], size: [w, d] }) => ({ kind: "rect", center: [x, y], size: [w, d] })),
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase-articulated-yard-1" },
  });
}
export const ARTICULATED_YARD_SHOWCASE = { sheetId, viewId, groupId, origin, records: ARTICULATED_YARD_RECORDS } as const;
export function showcaseArticulatedYardSheet(): readonly Command[] {
  const parts: Command[] = [], ids: string[] = [];
  for (const [i, record] of ARTICULATED_YARD_RECORDS.entries()) {
    const { input } = record, x = i * 4500, label = `AY-${i + 1}`;
    // The fixture begins at hinge angle zero; front axle origin is x=0, hinge x=-frontMm.
    const bodyId = `showcase-articulated-yard-${i + 1}`;
    ids.push(bodyId);
    parts.push({ type: "place_part", partId: bodyId, typeId: `${bodyId}-type`, partType: rectangularPart(`Chassis ${i + 1}`, [
      { rect: input.front, x: -input.frontMm, color: "electrical.switchgear_ansi61" },
      { rect: input.rear, x: -input.frontMm, color: "architecture.wood_door" },
    ]), levelId: "L1", position: at(x, 0), mark: label });
    for (const post of input.posts) {
      const id = `${bodyId}-${post.id}`;
      ids.push(id);
      parts.push({ type: "place_part", partId: id, typeId: `${id}-type`, partType: rectangularPart(`Bollard ${post.id}`, [
        { rect: post.rect, x: 0, color: "electrical.switchgear_ansi61" },
      ]), levelId: "L1", position: at(x, 0), mark: post.id.toUpperCase() });
    }
  }
  const rows = ARTICULATED_YARD_RECORDS.map(({ label, check }) => ({ runs: [{ text:
    `${label}: ${check.verdict}; clear prefix ${check.clearMs?.join(" to ") ?? "unproved"} ms; minimum steady turning diameter ${check.minimumMm.join("–")} mm (${check.turning}). ` +
    (check.hit ? `Witnessed ${check.hit.body} contact at ${check.hit.ms} ms, ${check.hit.post}; not first contact.` : "No contact in the proved declared program.")
  }] }));
  return [
    { type: "create_group", groupId, name: "G-473 Declared articulated yard", description: "Synthetic start-pose rectangles and alternate bollards; hidden except on this sheet.", defaultVisibility: "hide" },
    ...parts,
    { type: "assign_elements_to_group", groupId, ids },
    { type: "create_view", viewId, name: "Articulated yard, declared rectangles", viewType: "floor_plan", crop: { min: at(-2300, -800), max: at(5500, 1050) }, props: { discipline: "architecture", groupDisplay: { [groupId]: "show" }, level: "Level 1", scale: 40, detailLevel: "medium" } },
    { type: "create_sheet", sheetId, number: "G-473", name: "DECLARED ARTICULATED YARD", discipline: "general", group: "Coordination", sortOrder: 8473, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g473-articulated-yard", sheetId, viewId, center: { x: 154, y: 142 }, scale: 40 },
    { type: "create_text_note", itemId: "note-g473-articulated-yard", ownerId: sheetId, at: { x: 22, y: 20 }, width: 254, textSize: 3.0,
      paragraphs: [
        { runs: [{ text: "DECLARED PLANAR START POSES — AY-1 LEFT, AY-2 RIGHT", bold: true }] },
        ...rows,
        { runs: [{ text: "Recorded from actual checks.articulatedYard and its independent SHA-384 replay. Run check-articulated-yard to repeat. Declared static rectangles only, no building, terrain, height, tires or load proof. Not equipment clearance or safety approval." }] },
      ] },
  ];
}
