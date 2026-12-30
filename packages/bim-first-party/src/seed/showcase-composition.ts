// SPDX-License-Identifier: Apache-2.0
import { composeViewAnnotations, type Command, type ModelState } from "@permitzip/bim-kernel";

/**
 * S-538: whole-view note composition (`drafting.composeNotes` / `composeViewAnnotations`). Four small details
 * (millimetres, view coordinates) whose notes were dropped in a heap beside the work, every routed leader tied to a
 * named point of a drawn line:
 * - Architectural window jamb, as dropped: the heap left alone, for comparison.
 * - The same jamb, composed: the routed notes moved apart, the note placed by hand left exactly where it was.
 * - Mechanical duct and pipe under a beam, composed.
 * - Structural slab edge, composed, with one note caged behind a height dimension: reported unresolved and left in place.
 * The moves come from the composer, applied as ordinary note moves; no position below is tuned by hand.
 * Nothing here is a design; every dimension is an illustrative drawing input.
 */
export const COMPOSITION_SHEET = "sheet-s538";
export const COMPOSITION_VIEWS = {
  dropped: "view-s538-arch-dropped",
  architectural: "view-s538-arch",
  mechanical: "view-s538-mech",
  structural: "view-s538-struct",
} as const;
export const COMPOSITION_MANUAL_NOTE = "note-s538-arch-manual";
export const COMPOSITION_CAGED_NOTE = "note-s538-struct-caged";

const P = (x: number, y: number) => ({ x, y });
type Pt = readonly [number, number];
const line = (itemId: string, ownerId: string, a: Pt, b: Pt, weight: "wide" | "medium" | "thin" = "medium"): Command => ({
  type: "add_drawing_item", itemId, ownerId, shape: "line", points: [P(a[0], a[1]), P(b[0], b[1])], lineStyle: { weight },
});
// Without the structural graphics profile: this sheet shows the composer every discipline gets (S-543 shows the profile's).
const view = (viewId: string, name: string, discipline: string): Command => ({ type: "create_view", viewId, name, viewType: "detail", props: { scale: 10, discipline, ...(discipline === "structure" ? { graphicsProfile: null } : {}) } });
const routed = (itemId: string, ownerId: string, at: Pt, text: string, target: string, anchor: "start" | "end" | "mid", to: Pt, width = 34): Command => ({
  type: "create_text_note", itemId, ownerId, at: P(at[0], at[1]), width, textSize: 2.381, mask: true,
  paragraphs: [{ runs: [{ text }] }],
  leaders: [{ to: P(to[0], to[1]), ref: { elementId: target, anchor }, arrow: "filled_arrow", route: "auto" }],
});

/** A window jamb: wall faces, head and sill flashing, interior trim, with four routed notes in a heap and one placed by hand. */
function jamb(v: string, tag: string): Command[] {
  const id = (s: string) => `it-s538-${tag}-${s}`;
  const note = (s: string) => `note-s538-${tag}-${s}`;
  return [
    line(id("ext"), v, [0, -200], [0, 1400], "wide"),
    line(id("int"), v, [200, -200], [200, 1400], "wide"),
    line(id("head"), v, [-60, 1000], [260, 1000]),
    line(id("sill"), v, [-60, 200], [260, 200]),
    line(id("trim"), v, [200, 560], [260, 560]),
    line(id("rod"), v, [0, 640], [-40, 640], "thin"),
    // Show the same frame and insulated glazing behind both sets of leaders.
    // The head and sill flashings turn down and up respectively on the exterior and interior.
    line(id("head-drip"), v, [-60, 1000], [-60, 975]),
    line(id("sill-upstand"), v, [260, 200], [260, 230]),
    line(id("head-exterior"), v, [40, 1000], [40, 940]),
    line(id("head-interior"), v, [160, 1000], [160, 940]),
    line(id("head-stop"), v, [40, 940], [160, 940]),
    line(id("sill-exterior"), v, [40, 200], [40, 260]),
    line(id("sill-interior"), v, [160, 200], [160, 260]),
    line(id("sill-stop"), v, [40, 260], [160, 260]),
    line(id("outer-pane"), v, [90, 260], [90, 940], "thin"),
    line(id("inner-pane"), v, [110, 260], [110, 940], "thin"),
    // The heap: every note dropped at nearly the same spot, overlapping.
    routed(note("head"), v, [520, 760], "HEAD FLASHING, LAP OVER WRB", id("head"), "end", [260, 1000]),
    routed(note("sill"), v, [530, 730], "SILL PAN FLASHING, END DAMS", id("sill"), "end", [260, 200]),
    routed(note("trim"), v, [540, 700], "INTERIOR TRIM", id("trim"), "end", [260, 560]),
    routed(note("rod"), v, [550, 670], "SEALANT AND BACKER ROD", id("rod"), "end", [-40, 640]),
    {
      type: "create_text_note", itemId: note("manual"), ownerId: v, at: P(520, 1260), width: 34, textSize: 2.381, mask: true,
      paragraphs: [{ runs: [{ text: "WRB, PLACED BY HAND" }] }],
      leaders: [{ to: P(0, 1200), elbow: P(400, 1230), arrow: "filled_arrow" }],
    },
    { type: "set_view_crop", viewId: v, crop: { min: P(-450, -350), max: P(1500, 1500) } },
  ];
}

export function showcaseComposition(): readonly Command[] {
  const V = COMPOSITION_VIEWS;
  const m = V.mechanical;
  const s = V.structural;
  return [
    view(V.dropped, "WINDOW JAMB, NOTES AS DROPPED", "architecture"),
    ...jamb(V.dropped, "drop"),
    view(V.architectural, "WINDOW JAMB, NOTES COMPOSED", "architecture"),
    ...jamb(V.architectural, "arch"),

    view(m, "DUCT AND PIPE UNDER BEAM, COMPOSED", "mechanical"),
    line("it-s538-mech-beam-top", m, [-200, 1000], [1400, 1000], "wide"),
    line("it-s538-mech-beam-bot", m, [-200, 700], [1400, 700], "wide"),
    line("it-s538-mech-duct-top", m, [0, 600], [700, 600]),
    line("it-s538-mech-duct-bot", m, [0, 300], [700, 300]),
    line("it-s538-mech-hanger", m, [350, 700], [350, 600], "thin"),
    line("it-s538-mech-pipe", m, [0, 100], [700, 100]),
    routed("note-s538-mech-beam", m, [900, 420], "BEAM ABOVE", "it-s538-mech-beam-bot", "end", [1400, 700], 26),
    routed("note-s538-mech-duct", m, [905, 400], "SUPPLY DUCT, LINED", "it-s538-mech-duct-top", "end", [700, 600], 30),
    routed("note-s538-mech-hanger", m, [910, 380], "TRAPEZE HANGER", "it-s538-mech-hanger", "mid", [350, 650], 30),
    routed("note-s538-mech-pipe", m, [915, 360], "HW PIPE, INSULATED", "it-s538-mech-pipe", "end", [700, 100], 30),
    { type: "set_view_crop", viewId: m, crop: { min: P(-300, -250), max: P(1900, 1150) } },

    view(s, "SLAB EDGE, COMPOSED, ONE NOTE CAGED", "structure"),
    line("it-s538-struct-top", s, [-800, 0], [0, 0], "wide"),
    line("it-s538-struct-bot", s, [-800, -250], [0, -250], "wide"),
    line("it-s538-struct-edge", s, [0, 0], [0, -250], "wide"),
    line("it-s538-struct-angle", s, [0, -250], [0, -400]),
    // Two notes dropped on top of each other below the slab.
    routed("note-s538-struct-edge", s, [-560, -560], "SLAB EDGE", "it-s538-struct-edge", "mid", [0, -125], 22),
    routed("note-s538-struct-angle", s, [-550, -580], "EDGE ANGLE", "it-s538-struct-angle", "end", [0, -400], 22),
    // A height dimension the full depth of the view stands between this note and its target: nothing within reach helps.
    { type: "add_drawing_item", itemId: "it-s538-struct-height", ownerId: s, shape: "dimension", points: [P(250, -900), P(250, 900)], dim: { kind: "aligned", offsetMm: 0 } },
    routed(COMPOSITION_CAGED_NOTE, s, [500, 200], "T.O. SLAB", "it-s538-struct-top", "end", [0, 0], 20),
    { type: "set_view_crop", viewId: s, crop: { min: P(-1000, -950), max: P(900, 950) } },

    { type: "create_sheet", sheetId: COMPOSITION_SHEET, number: "S-538", name: "NOTES COMPOSED ACROSS A VIEW", discipline: "structure", group: "Structural", sortOrder: 380 },
    { type: "place_viewport", viewportId: "vp-s538-dropped", sheetId: COMPOSITION_SHEET, viewId: V.dropped, center: P(175, 355) },
    { type: "place_viewport", viewportId: "vp-s538-arch", sheetId: COMPOSITION_SHEET, viewId: V.architectural, center: P(470, 355) },
    { type: "place_viewport", viewportId: "vp-s538-mech", sheetId: COMPOSITION_SHEET, viewId: m, center: P(175, 130) },
    { type: "place_viewport", viewportId: "vp-s538-struct", sheetId: COMPOSITION_SHEET, viewId: s, center: P(470, 130) },
  ];
}

/** The composer's proposal for each composed view (not the one kept as dropped), as the note moves applying it makes. */
export function showcaseCompositionMoves(model: ModelState): readonly Command[] {
  const V = COMPOSITION_VIEWS;
  return [V.architectural, V.mechanical, V.structural].flatMap((v) => composeViewAnnotations(model, v).moves.map((mv): Command => ({ type: "move_text_note", itemId: mv.itemId, at: mv.at })));
}
