// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * S-552: what a slab prints before and after somebody says what it is.
 *
 * Three bays drawn as ordinary slabs. Bay A is left as one and prints its slab note. Bay B is stated to be on metal
 * deck: it stays a slab, and one note names the slab, its bars, the deck and the way it spans. Bay C is stated to be
 * bare roof deck, which changes its class and prints the deck note. Synthetic, far outside the campus, in its own group
 * shown only on S-552.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 1_100_000;
const Y0 = 1_060_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });

export const SLAB_ON_DECK_GROUP = "group-s552-slab-on-deck";
export const SLAB_ON_DECK_SHEET = "sheet-s552";
const BARS = { "struct.slab_rebar_size": "#4", "struct.slab_rebar_spacing": 12 * IN, "struct.slab_rebar_direction": "EW", "struct.slab_rebar_layer": "top" };
const CONCRETE = { "material.id": "architecture.concrete_slab" };
const DECK = { "struct.deck_profile": "1.5VL", "struct.deck_gauge": "20", "struct.deck_reference": "S0.02" };

export function showcaseSlabOnDeck(): readonly Command[] {
  const slab = (bay: string, x: number, thickIn: number, spanDirectionDeg: number | undefined, values: Record<string, string | number>): Command => ({
    type: "create_element", elementId: `s552-slab-${bay}`, levelId: "L2", kind: "slab", size: { thicknessMm: thickIn * IN }, values,
    placement: { kind: "area", outline: [at(x, 0), at(x + 30, 0), at(x + 30, 24), at(x, 24)], ...(spanDirectionDeg === undefined ? {} : { spanDirectionDeg }) },
  } as Command);
  return [
    slab("A", 0, 5, undefined, { mark: "S552 A", ...CONCRETE, ...BARS }),
    slab("B", 40, 5, 90, { mark: "S552 B", ...CONCRETE, ...BARS, ...DECK, "struct.slab_on_deck": "yes" }),
    slab("C", 80, 1.5, 0, { mark: "S552 C", ...DECK, "struct.deck_profile": "1.5B", "struct.deck_gauge": "22" }),
    { type: "set_element_class", elementIds: ["s552-slab-C"], classId: "struct.roof_deck" },
    { type: "create_group", groupId: SLAB_ON_DECK_GROUP, name: "S-552 Slabs and decks", description: "Slabs as drawn, on metal deck, and as bare deck, shown only on S-552.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: ["s552-slab-A", "s552-slab-B", "s552-slab-C"], groupId: SLAB_ON_DECK_GROUP },
    {
      type: "create_view", viewId: "view-s552-plan", name: "Slabs and decks", viewType: "floor_plan", crop: { min: at(-4, -4), max: at(114, 28) },
      props: { level: "Level 2", scale: 64, discipline: "structure", groupDisplay: { [SLAB_ON_DECK_GROUP]: "show" } },
    } as Command,
    { type: "create_sheet", sheetId: SLAB_ON_DECK_SHEET, number: "S-552", name: "SLAB OR DECK", discipline: "structure", group: "Structural", sortOrder: 552 },
    { type: "place_viewport", viewportId: "vp-s552-plan", sheetId: SLAB_ON_DECK_SHEET, viewId: "view-s552-plan", center: { x: 350, y: 190 } },
    {
      type: "create_text_note", itemId: "note-s552-basis", ownerId: SLAB_ON_DECK_SHEET, at: { x: 70, y: 350 }, width: 280, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "THREE BAYS DRAWN AS SLABS", bold: true }] },
        { runs: [{ text: "1. LEFT: LEFT AS A SLAB. IT PRINTS ITS SLAB NOTE, AND A DECK NOTE IS REFUSED." }] },
        { runs: [{ text: "2. MIDDLE: STATED TO BE ON METAL DECK. IT IS STILL A SLAB. ONE NOTE NAMES BOTH, AND THE LINES SHOW THE SPAN." }] },
        { runs: [{ text: "3. RIGHT: STATED TO BE BARE ROOF DECK. ITS CLASS CHANGES. A SLAB THAT HOLDS CONCRETE IS REFUSED THIS." }] },
        { runs: [{ text: "NO COMPOSITE STRENGTH IS CLAIMED. VALUES ARE SYNTHETIC." }] },
      ],
    },
  ];
}
