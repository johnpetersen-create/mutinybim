// SPDX-License-Identifier: Apache-2.0
/**
 * Flash a window with real pieces, say which goes over which, and check it.
 *
 * The sill, jamb and head flashings are placed parts. `barriers.piece` says
 * what each keeps out, `barriers.lap` which one is outside, and `barriers.end`
 * how the other edges stop. The Architecture add-on then measures every lap
 * from the bodies, finds the ones water would get behind, and works out the
 * order they go in.
 *
 * `reverse_sill` puts the sill flashing's outer leg behind the wall sheet: the
 * review then names both pieces and the edge that catches water. `short_lap`
 * cuts that leg to 2 in. where 4 in. is asked for.
 *
 * The 4 in. laps here are this sample's own numbers. Use the ones your product
 * data and details give, and put where they come from in `basis`.
 *
 * Run it: `npm run example -- barrier-laps`.
 */
import { barriers, building, checks, defineScript, documents, equipment, parts, rendering, units } from "@permitzip/bim-script";

const { ft, in: inch, mm } = units;
/** The sample wall stands on its own, clear of a building drawn at the origin. */
const EAST = 400, NORTH = 900;
const at = (x: number, y: number) => ({ x: ft(EAST + x), y: ft(NORTH + y) });

/** Sheet metal or membrane, in. Every size below is in inches. */
const SHEET = 0.04;
/** Leg of every flashing on the wall. */
const LEG = 4;
/** How far the sill pan runs into the opening, and how much it falls to the outside over that. */
const DEEP = 5, FALL = 0.5;
const BASIS = "Sample detail, 4 in. laps";

/**
 * One flat leaf, drawn seen from the side and pushed along the wall. The first number of a corner is out of the wall (0 on
 * the face of the wall sheet), the second up from the opening's edge. `along` runs west to east.
 */
type Leaf = { readonly id: string; readonly side: readonly (readonly [number, number])[]; readonly along: readonly [number, number] };
const upright = (id: string, x: number, z: readonly [number, number], along: readonly [number, number]): Leaf =>
  ({ id, side: [[x, z[0]], [x + SHEET, z[0]], [x + SHEET, z[1]], [x, z[1]]], along });
/** A leaf that runs from one point to another, one sheet thick upward. */
const sloped = (id: string, from: readonly [number, number], to: readonly [number, number], along: readonly [number, number]): Leaf =>
  ({ id, side: [from, to, [to[0], to[1] + SHEET], [from[0], from[1] + SHEET]], along });
const MATERIALS = { membrane: "project.sample_flashing", metal: "project.sample_metal" } as const;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    reverse_sill: { type: "boolean", label: "Put the sill flashing behind the wall sheet", default: false },
    short_lap: { type: "boolean", label: "Cut the sill flashing's outer leg to 2 in.", default: false },
  },
  notes: { publicNote: "Flash a sample window with real pieces, measure every lap and work out the install order." },
  run(ctx, params) {
    const level = building.level(ctx, { name: "Barrier sample", elevation: ft(0) });

    // The wall: its outermost layer is the sheet that keeps water and air out. Cladding is left off so the flashing shows.
    rendering.defineMaterial(ctx, { id: MATERIALS.membrane, name: "Self-adhered flashing", color: "#2f6fb3" });
    rendering.defineMaterial(ctx, { id: MATERIALS.metal, name: "Sheet metal flashing", color: "#8a939b", pattern: "metal" });
    const sheet = rendering.defineMaterial(ctx, { id: "project.sample_wrb", name: "Water-resistive sheet", color: "#7fb7d9" });
    const plywood = rendering.defineMaterial(ctx, { id: "project.barrier_plywood", name: "Plywood sheathing", color: "#c9a878", pattern: "wood" });
    const studs = rendering.defineMaterial(ctx, { id: "project.barrier_studs", name: "2x6 studs", category: "framing", color: "#ead9a8", pattern: "insulation" });
    const layers = rendering.defineLayerSet(ctx, { id: "project.barrier_wall", name: "Sheathed 2x6 wall", layers: [
      { material: sheet, thickness: inch(SHEET), function: "membrane" },
      { material: plywood, thickness: inch(0.5), function: "substrate" },
      { material: studs, thickness: inch(5.5), function: "structure", studSpace: true },
    ] });
    // It runs east, so its outside is south, on its right.
    const wall = building.wall(ctx, { level, from: at(0, 0), to: at(8, 0), height: ft(9), thickness: inch(SHEET + 6) });
    rendering.setFaceMaterials(ctx, wall, { exteriorSide: "right" });
    rendering.setLayerSet(ctx, wall, layers);
    const window = building.window(ctx, { wall, along: ft(4), width: ft(3), height: ft(4), sill: ft(3), mark: "BW-W1" });

    // The flashings, in the order they go on.
    const place = (typeId: string, name: string, material: string, along: number, z: number, leaves: readonly Leaf[]) => {
      const part = parts.part(name, { type: "Sample", category: "generic", hosting: "wall_face" });
      // It belongs to the opening it is mounted at, so it may turn into it without counting as a clash with the wall.
      part.param("opening_accessory", { label: "Opening accessory", value: true });
      // Mounted on this face, a part's x runs west.
      for (const l of leaves) part.extrude(parts.polygon(l.side.map(([x, y]) => [inch(x), inch(y)] as const)), { on: "front", from: inch(-l.along[1]), to: inch(-l.along[0]), id: l.id, material });
      ctx.edit({ type: "save_part_types", label: name, types: [{ typeId, definition: part.build() }] });
      return equipment.place(ctx, { level, type: typeId, onWall: { wall, along: ft(along), side: -1 }, height: ft(z) }).id;
    };
    const opening = [-18, 18] as const, wide = [-18 - LEG, 18 + LEG] as const;
    // The pan falls to the outside, and its back dam stops what gets that far.
    const sill = place("example.barrier_sill", "Sill flashing", MATERIALS.membrane, 4, 3, [
      upright("front_leg", params.reverse_sill ? -2 * SHEET : 0, [params.short_lap ? -2 : -LEG, 0], wide),
      sloped("pan", [0, 0], [-DEEP, FALL], opening),
      upright("back_dam", -DEEP - SHEET, [FALL, FALL + 1], opening),
    ]);
    const jamb = (side: 1 | -1) => place(`example.barrier_jamb_${side === 1 ? "east" : "west"}`, "Jamb flashing", MATERIALS.membrane, 4 + side * 1.5, 3, [
      upright("face_leg", SHEET, [-3, 49], side === 1 ? [0, LEG] : [-LEG, 0]),
      { id: "return_leg", side: [[2 * SHEET, SHEET], [-DEEP, FALL + SHEET], [-DEEP, 48], [2 * SHEET, 48]], along: side === 1 ? [-SHEET, 0] : [0, SHEET] },
    ]);
    const jambs = [jamb(-1), jamb(1)];
    const head = place("example.barrier_head", "Head flashing", MATERIALS.metal, 4, 7, [
      upright("back_leg", 2 * SHEET, [0, LEG], wide),
      sloped("cap", [2 * SHEET, 0], [1.5, -0.25], wide),
      upright("drip", 1.5, [-0.75, -0.25 + SHEET], wide),
    ]);

    // What each keeps out. The wall sheet is a layer, the rest are parts put on the wall.
    const wrb = barriers.piece(ctx, { element: wall, layer: sheet, controls: ["water", "air"], name: "Wall sheet" });
    const sillPiece = barriers.piece(ctx, { element: sill, controls: ["water", "air"], substrate: wall, name: "Sill flashing" });
    const jambPieces = jambs.map((id, i) => barriers.piece(ctx, { element: id, controls: ["water", "air"], substrate: wall, name: i === 0 ? "West jamb flashing" : "East jamb flashing" }));
    const headPiece = barriers.piece(ctx, { element: head, controls: "water", substrate: wall, name: "Head flashing" });

    // Which goes over which. The lengths are measured, never typed.
    const required = { required: inch(4), basis: BASIS };
    barriers.lap(ctx, { ...(params.reverse_sill ? { over: wrb, under: sillPiece } : { over: sillPiece, under: wrb }), ...required, bond: "adhered" });
    for (const j of jambPieces) {
      barriers.lap(ctx, { over: j, under: wrb, ...required, bond: "adhered" });
      barriers.lap(ctx, { over: j, under: sillPiece, required: inch(3), basis: "Sample detail, 3 in. at corners", bond: "adhered" });
      barriers.lap(ctx, { over: headPiece, under: j, required: inch(1), basis: "Sample detail, 1 in. at the head", bond: "loose" });
    }
    // The wall sheet is left loose at the head, and laid down once the metal is in.
    barriers.lap(ctx, { over: wrb, under: headPiece, ...required, bond: "loose", foldedBack: true });

    // How the other edges stop.
    barriers.end(ctx, { piece: sillPiece, edges: "top", end: "sealed", to: window, basis: BASIS });
    for (const j of jambPieces) barriers.end(ctx, { piece: j, edges: ["in", "top"], end: "sealed", to: window, basis: BASIS });
    barriers.end(ctx, { piece: headPiece, edges: "bottom", end: "drip_edge" });
    barriers.end(ctx, { piece: headPiece, edges: ["start", "end"], end: "end_dam", basis: BASIS });
    barriers.end(ctx, { piece: wrb, edges: "bottom", end: "open_to_drain", basis: BASIS });
    barriers.end(ctx, { piece: wrb, edges: ["top", "start", "end"], end: "termination_bar", basis: "Edge of the sample wall" });

    const review = barriers.review(ctx, { pieces: [wrb, sillPiece, ...jambPieces, headPiece] });
    const called = new Map(review.pieces.map((p) => [p.id, p.name]));
    const inches = (length: number | null) => (length === null ? "not known" : `${Math.round(length / 25.4 * 16) / 16} in.`);
    ctx.report("Laps", review.laps.map((l) => `${called.get(l.over)} over ${called.get(l.under)}: ${inches(l.lapMm)}, ${inches(l.requiredMm)} required`));
    ctx.report("Install order", review.order.map((s) => `${s.step}. ${s.text}`));
    ctx.report("Area, sq ft", review.pieces.map((p) => `${p.name}: ${(p.areaMm2 / 92_903.04).toFixed(1)} of ${p.material || "no material"}`));
    ctx.report("Found", review.findings.map((f) => `${f.rule}: ${f.message}`));
    ctx.report("Not checked", review.notChecked.map((n) => n.message));
    // The model check says the same, and it runs again on every save.
    const report = checks.clashReport(ctx, { scope: "all", onlyRules: ["barrier-reversed-lap", "barrier-short-lap", "barrier-gap", "barrier-edge-no-end"], detail: "compact" });
    ctx.report("Model check", report.findings?.map((f) => f.message) ?? []);

    // A section and a 3D view cut from the same parts.
    const sheetId = documents.sheet(ctx, { number: "A-955", name: "Window flashing laps" });
    const section = documents.sectionView(ctx, { name: "Section at flashed window", from: at(4, -1), to: at(4, 1), direction: 1, depth: ft(1), scale: 8, crop: { from: { x: ft(0), y: ft(2) }, to: { x: ft(2), y: ft(8) } } });
    documents.setView(ctx, section, { detailLevel: "fine", cutFill: "material" });
    documents.place(ctx, sheetId, section, { x: mm(200), y: mm(300) });
    ctx.label("Window flashing laps");
  },
});
