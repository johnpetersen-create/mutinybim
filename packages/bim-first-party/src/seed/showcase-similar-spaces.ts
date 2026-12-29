// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, type Command } from "@permitzip/bim-kernel";

export const SIMILAR_SPACES_SHOWCASE_SHEET = "sheet-g965-similar-spaces";
export const SIMILAR_SPACES_SHOWCASE_VIEW = "view-g965-similar-spaces";
/** The query: Building B's office 219A, a room made from its walls with one door. */
export const SIMILAR_SPACES_SHOWCASE_QUERY = "sp-219a";

/**
 * The build-ups G-965 gives two roof decks: the data hall deck over room 219
 * and the Building A west deck over the mezzanine loft, each as thick as the
 * deck so the layers fit its body. The walls around 219 and the slab under
 * it are in the Showcase energy run (the saved results of RTU-1 and RTU-81); a
 * build-up on them would change that run, so they stay without one and the
 * sheet shows them as missing.
 */
export const SIMILAR_SPACES_LAYER_SETS = {
  roofDeck: { id: "project.g965_roof_deck", name: "Concrete roof deck", layers: [
    { materialId: "architecture.concrete_slab", thicknessMm: 102, function: "structure" },
  ] },
  metalDeck: { id: "project.g965_metal_deck_roof", name: "Concrete on metal deck", layers: [
    { materialId: "architecture.concrete_slab", thicknessMm: 64, function: "structure" },
    { materialId: "architecture.galvanized_steel", thicknessMm: 38, function: "structure" },
  ] },
} as const;

/** Which elements take which build-up: the data hall deck and the Building A west deck. */
export const SIMILAR_SPACES_ASSEMBLY_ELEMENTS: Readonly<Record<keyof typeof SIMILAR_SPACES_LAYER_SETS, readonly string[]>> = {
  roofDeck: ["deck-dh-roof"],
  metalDeck: ["deck-roof-west"],
};

/** G-965 compares the campus's rooms with 219A, live from the model each time it is drawn. */
export function showcaseSimilarSpacesSheet(): Command[] {
  const kind = "architecture.similar_spaces";
  const SHEET = SIMILAR_SPACES_SHOWCASE_SHEET;
  const sets = Object.keys(SIMILAR_SPACES_LAYER_SETS) as (keyof typeof SIMILAR_SPACES_LAYER_SETS)[];
  return [
    ...sets.map((k): Command => {
      const s = SIMILAR_SPACES_LAYER_SETS[k];
      return { type: "save_catalog_entry", entry: { type: "material_layer_set", id: s.id, name: s.name, layers: s.layers.map((l) => ({ ...l })) } } as Command;
    }),
    ...sets.map((k): Command => ({ type: "set_element_values", elementIds: [...SIMILAR_SPACES_ASSEMBLY_ELEMENTS[k]], values: { "material.layer_set": SIMILAR_SPACES_LAYER_SETS[k].id } })),
    {
      type: "create_view", viewId: SIMILAR_SPACES_SHOWCASE_VIEW, name: "Rooms like 219A", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind, elementId: SIMILAR_SPACES_SHOWCASE_QUERY, template: builtinFormTemplate(kind), graphics: { textSizeMm: 1.45 } } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-965", name: "ROOMS LIKE THIS ONE", discipline: "general", group: "General", sortOrder: 965, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g965-similar-spaces", ownerId: SHEET, at: { x: 19, y: 21 }, width: 310, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "ROOMS LIKE THIS ONE: THE CAMPUS'S ROOMS COMPARED WITH OFFICE 219A, PROPERTY BY PROPERTY.", bold: true }] },
        { runs: [{ text: "Each room is compared on use, floor area, aspect (long side over short side of the smallest rectangle around it), ceiling height, exterior wall length, doors and assemblies. Each cell gives the room's value and how close it is, 1 being the same. A property a room can't give is marked MISSING with the reason in the script read, and counts as no match. MATCH is the weighted mean, here with every weight 1; there is no hidden score." }] },
        { runs: [{ text: "ASSEMBLIES compares the layer sets of the walls around a room, the slab under it and the slab or roof over it, by layer order, thickness and materials. A part either room can't give counts 0, and the cell names it. Two roof decks carry build-ups: concrete over the data hall and concrete on metal deck over the mezzanine loft. The walls and slab around 219, and most other Showcase slabs and roofs, name none, so they show as missing." }] },
        { runs: [{ text: "Only rooms made from their walls give exterior wall length, doors and wall assemblies. The last column lists the wall types, part types and open questions a room has that 219A hasn't. Room 219, which 219A sits inside, is left out. Run it with your own weights: building.similarSpaces (example similar-spaces)." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g965-similar-spaces", sheetId: SHEET, viewId: SIMILAR_SPACES_SHOWCASE_VIEW, center: { x: 180, y: 120 }, title: "none" },
  ];
}
