// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * A-205: which slabs and doors face the outdoors. Three bays on Level 1, and
 * what the envelope check (`envelope-missing-thermal-data`) says of each:
 *
 * - Bay 1: a hall open to its gable roof, with two low rooms at its east end.
 *   Deck D-1 over them is open to the hall, so it is indoors: clear. Doors ID-1
 *   and ID-2 go from the hall to the rooms: clear, although the partition
 *   between the rooms meets their wall at its middle. Window EW-1 in the
 *   outside wall has no U-factor or SHGC. Reported.
 * - Bay 2: slab AF-1 closes a room off from the gable over it, and no room is
 *   drawn up there. Reported as a slab under a roof: energy codes count the
 *   floor of an unconditioned attic as envelope.
 * - Bay 3: roof deck RD-1 under canopy R-3, open to the north and south.
 *   Reported as an exterior slab.
 *
 * Every other slab, wall and roof has its layer set. The rooms are not saved:
 * the building's loads, lighting and envelope reports count every room in the
 * model. The example indoor-deck-envelope with `showcase` on places them in
 * its preview and runs the check. Synthetic, far from the campus and hidden in
 * every other view.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 700_000;
const Y0 = 540_000;
/** Level 2, as the Showcase draws it: every roof's underside starts here. */
const EAVE_FT = 12;
const DEPTH_FT = 24;
const HALL_FT = 24;
const LOW_FT = 8;
const DECK_FT = 8.5;
/** Each bay's west wall line and width. */
const BAYS = [[0, 36], [42, 20], [68, 20]] as const;
const WALL = Math.round(6 * IN);
const DECK = Math.round(6 * IN);

export const INDOOR_DECKS_SHEET = "sheet-a205-indoor-decks";
export const INDOOR_DECKS_GROUP = "group-a205-indoor-decks";
/** The strip's doors and window are not the building's: its schedules leave them out. */
export const EXCLUDE_INDOOR_DECKS = { path: "group_id", op: "not_equals", value: INDOOR_DECKS_GROUP } as const;
export const INDOOR_DECKS_IDS = {
  floors: ["a205-floor-1", "a205-floor-2", "a205-floor-3"],
  shell: ["a205-s1", "a205-e1", "a205-n1", "a205-w1", "a205-s2", "a205-e2", "a205-n2", "a205-w2", "a205-s3", "a205-e3", "a205-n3", "a205-w3"],
  partitions: ["a205-shared", "a205-partition"],
  doors: ["a205-door-1", "a205-door-2"],
  window: ["a205-window"],
  roofs: ["a205-roof-1", "a205-roof-2", "a205-roof-3"],
  deck: ["a205-deck"],
  atticFloor: ["a205-attic-floor"],
  roofDeck: ["a205-roof-deck"],
} as const;
/** A place inside each room, in mm. Not saved in the Showcase (see above). */
export const INDOOR_DECKS_ROOMS = ([["HALL", 6, 6], ["OFFICE", 30, 6], ["STORE", 30, 18], ["SHOP", 48, 6], ["KIOSK", 74, 6]] as const)
  .map(([name, x, y], i) => ({ id: `a205-room-${i + 1}`, number: `X${i + 1}`, name, seed: { x: Math.round(X0 + x * FT), y: Math.round(Y0 + y * FT) } }));
/** What the envelope check reports on the strip once its rooms are placed: the element, and how its message starts. */
export const INDOOR_DECKS_FINDINGS: readonly (readonly [id: string, says: string])[] = [
  ["a205-attic-floor", "slab, under a roof with no room drawn between them, is missing material.layer_set"],
  ["a205-roof-deck", "exterior slab is missing material.layer_set"],
  ["a205-window", "exterior window EW-1 is missing numeric U-factor (u_value) and SHGC (shgc)"],
];

const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

export function showcaseIndoorDecks(): readonly Command[] {
  const ids = INDOOR_DECKS_IDS;
  const wall = (id: string, from: readonly [number, number], to: readonly [number, number], heightFt: number, layers: string): Command => ({
    type: "create_element", elementId: id, levelId: "L1", kind: "wall", values: { "material.layer_set": layers },
    placement: { kind: "line", start: at(...from), end: at(...to) }, size: { thicknessMm: WALL, heightMm: Math.round(heightFt * FT) },
  });
  /** A bay's four walls, counterclockwise from the south; `endsFt` is the height of the north and south ones. */
  const shell = (i: 0 | 1 | 2, endsFt = EAVE_FT): Command[] => {
    const [x, w] = BAYS[i], layers = "architecture.ext_wall_stucco_r20";
    const id = (k: number) => ids.shell[4 * i + k] ?? "";
    return [
      wall(id(0), [x, 0], [x + w, 0], endsFt, layers), wall(id(1), [x + w, 0], [x + w, DEPTH_FT], EAVE_FT, layers),
      wall(id(2), [x + w, DEPTH_FT], [x, DEPTH_FT], endsFt, layers), wall(id(3), [x, DEPTH_FT], [x, 0], EAVE_FT, layers),
    ];
  };
  const roof = (i: 0 | 1 | 2): Command => {
    const [x, w] = BAYS[i];
    return {
      type: "create_element", elementId: ids.roofs[i], levelId: "L2", kind: "architecture.roof",
      values: { mark: `R-${i + 1}`, "material.layer_set": "architecture.roof_standing_seam_r30", ...(i < 2 ? { "architecture.roof_form": "gable", "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 0 } : { "architecture.roof_form": "flat" }) },
      placement: { kind: "area", outline: rect(x - 1, -1, x + w + 1, DEPTH_FT + 1) }, size: { thicknessMm: Math.round(8 * IN) },
    };
  };
  const slab = (id: string, mark: string, outline: ReturnType<typeof rect>, topFt: number): Command[] => [
    { type: "create_element", elementId: id, levelId: "L1", kind: "slab", values: { mark }, placement: { kind: "area", outline }, size: { thicknessMm: DECK } },
    { type: "set_element_placement", elementId: id, placement: { kind: "area", levelId: "L1", outline, offsetMm: Math.round(topFt * FT), vertical: "top" } },
  ];
  const door = (id: string, mark: string, hostId: string, alongFt: number): Command => ({
    type: "create_hosted", elementId: id, kind: "opening", openingType: "door", hostId, s: Math.round(alongFt * FT), side: 1, mark, size: { widthMm: Math.round(3 * FT), heightMm: Math.round(7 * FT) },
  });
  const [attic, atticW] = BAYS[1], [canopy, canopyW] = BAYS[2];
  const end = canopy + canopyW;
  const planId = "view-a205-plan", sectionId = "view-a205-section";
  const sheetId = INDOOR_DECKS_SHEET;
  const groupId = INDOOR_DECKS_GROUP;
  const line = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  const inner = "architecture.int_partition_gypsum";
  return [
    ...ids.floors.map((id, i): Command => {
      const [x, w] = BAYS[i] ?? BAYS[0];
      return { type: "create_element", elementId: id, levelId: "L1", kind: "slab", values: { mark: `S-${i + 1}`, "material.layer_set": "architecture.floor_terrazzo_on_concrete" }, placement: { kind: "area", outline: rect(x, 0, x + w, DEPTH_FT) }, size: { thicknessMm: DECK } };
    }),
    ...shell(0), ...shell(1), ...shell(2, LOW_FT),
    // The low rooms' wall runs the depth of the hall, and the partition behind it meets it at its middle.
    wall(ids.partitions[0], [HALL_FT, 0], [HALL_FT, DEPTH_FT], LOW_FT, inner),
    wall(ids.partitions[1], [HALL_FT, DEPTH_FT / 2], [BAYS[0][1], DEPTH_FT / 2], LOW_FT, inner),
    ...ids.roofs.map((_, i) => roof(i as 0 | 1 | 2)),
    ...slab(ids.deck[0], "D-1", rect(HALL_FT, 0, BAYS[0][1], DEPTH_FT), DECK_FT),
    ...slab(ids.atticFloor[0], "AF-1", rect(attic, 0, attic + atticW, DEPTH_FT), DECK_FT),
    ...slab(ids.roofDeck[0], "RD-1", rect(canopy, 0, canopy + canopyW, DEPTH_FT), DECK_FT),
    door(ids.doors[0], "ID-1", ids.partitions[0], 6),
    door(ids.doors[1], "ID-2", ids.partitions[0], 18),
    {
      type: "create_hosted", elementId: ids.window[0], kind: "opening", openingType: "window", hostId: ids.shell[3], s: Math.round(18 * FT), side: 1, mark: "EW-1",
      size: { widthMm: Math.round(4 * FT), heightMm: Math.round(4 * FT) }, values: { "opening.sill_mm": Math.round(3 * FT) },
    },
    { type: "create_group", groupId, name: "A-205 Indoor Decks", description: "A deck inside a tall hall, an attic floor and a roof deck under a canopy, checked for thermal data; shown only on A-205.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: Object.values(ids).flat() },
    {
      type: "create_view", viewId: planId, name: "Indoor Decks Plan", viewType: "floor_plan", crop: { min: at(-3, -3), max: at(end + 3, DEPTH_FT + 3) },
      props: { level: "Level 1", scale: 64, discipline: "architecture", groupDisplay: { [groupId]: "show" } },
    },
    // Through the south rooms and both indoor doors' wall, looking north.
    {
      type: "create_view", viewId: sectionId, name: "Section Along the Three Bays", viewType: "section",
      crop: { min: { x: 0, y: -1.5 * FT }, max: { x: (end + 15) * FT, y: 19 * FT } },
      props: { scale: 64, discipline: "architecture", groupDisplay: { [groupId]: "show" }, section: { start: at(-3, 8), end: at(end + 3, 8), depthMm: Math.round(17 * FT), direction: 1 } },
    },
    ...([["HALL", 9, 5], ["OFFICE", 28.8, 5], ["SHOP", attic + 8.8, 5], ["KIOSK", canopy + 8.6, 5]] as const).map(([text, x, y], i): Command => ({
      type: "add_drawing_item", itemId: `name-a205-section-${i + 1}`, ownerId: sectionId, shape: "text", points: [{ x: (x + 3) * FT, y: y * FT }], text, textSize: 2.4,
    })),
    // Tags read each slab's mark. The room names are typed, because the rooms aren't saved.
    ...([[ids.deck[0], 30], [ids.atticFloor[0], attic + atticW / 2], [ids.roofDeck[0], canopy + canopyW / 2]] as const).map(([id, x]): Command => ({
      type: "add_drawing_item", itemId: `tag-${id}`, ownerId: sectionId, shape: "tag", points: [{ x: (x + 3) * FT, y: 9.9 * FT }], tag: { elementId: id, template: "mark", leader: false },
    })),
    ...INDOOR_DECKS_ROOMS.map(({ id, name, seed }): Command => ({
      type: "add_drawing_item", itemId: `name-${id}`, ownerId: planId, shape: "text", points: [{ x: seed.x, y: Math.round(seed.y + 4 * FT) }], text: name, textSize: 2.4,
    })),
    { type: "create_sheet", sheetId, number: "A-205", name: "INDOOR AND OUTDOOR DECKS", discipline: "architecture", group: "Architectural", sortOrder: 205 },
    { type: "place_viewport", viewportId: "vp-a205-section", sheetId, viewId: sectionId, center: { x: 291, y: 120 } },
    { type: "place_viewport", viewportId: "vp-a205-plan", sheetId, viewId: planId, center: { x: 270, y: 320 } },
    {
      type: "create_text_note", itemId: "note-a205-decks", ownerId: sheetId, at: { x: 560, y: 60 }, width: 220, textSize: 3,
      paragraphs: [
        { runs: [{ text: "WHICH SLABS AND DOORS FACE THE OUTDOORS", bold: true, size: 4.5 }] },
        line("Read the three bays from left to right in section."),
        line("BAY 1   CLEAR   DECK D-1 IS OPEN TO THE HALL, UNDER THE HALL'S ROOF. DOORS ID-1 AND ID-2 GO FROM THE HALL TO A ROOM."),
        line("BAY 1   WARNING   WINDOW EW-1 IN THE OUTSIDE WALL HAS NO U-FACTOR OR SHGC."),
        line("BAY 2   WARNING   SLAB AF-1 CLOSES THE SHOP OFF FROM THE ROOF, AND NO ROOM IS DRAWN OVER IT. GIVE IT A LAYER SET, OR DRAW THE SPACE OVER IT."),
        line("BAY 3   WARNING   ROOF DECK RD-1 IS OUTDOORS UNDER CANOPY R-3. IT HAS NO LAYER SET."),
        line("ENVELOPE CHECK", true),
        line("The envelope-missing-thermal-data rule asks for thermal data on what stands between a room and the outdoors. It follows the walls that reach the roof over a slab. The slab is indoors when a room open to that roof is found within them."),
        line("Energy codes count the floor of an unconditioned attic as part of the envelope, so AF-1 is reported until its layer set is given or the space over it is drawn. The rooms are not saved, so the building's loads and envelope reports don't count them. Run the BIMScript example indoor-deck-envelope with showcase=true to place them in a preview and read this check."),
      ],
    },
  ];
}
