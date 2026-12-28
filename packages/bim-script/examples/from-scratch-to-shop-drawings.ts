// SPDX-License-Identifier: Apache-2.0
/**
 * From an empty project to shop drawings: a one-bay shop, 24 x 16 ft, its steel
 * frame, its walls, one pressed-steel door frame worked out from the wall, every
 * piece of that frame laid flat, and three sheets.
 *
 * `step` builds it a part at a time, in the order listed, so people can watch.
 * `all` is the same steps in one go. Each step runs once. After it, the
 * change-the-wall example changes the wall and works the door frame again.
 *
 * Steel sizes, plates, rods and footings are typed in to draw with. Nothing is
 * designed: no loads, no code check. S-101 is a framing plan with lists, not a
 * steel shop drawing. HM-101 is the shop drawing: the door frame's own steel.
 * All synthetic. Frame sizes are typical, to check with the shop.
 */
import { anchorage, building, checks, defineScript, documents, drafting, equipment, units, type HollowMetalFrameInfo } from "@permitzip/bim-script";

const { ft, mm } = units;
const inch = units.in;
const inMm = (length: Parameters<typeof units.in_>[0]) => Math.round(units.in_(length, "mm") * 100) / 100;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const paper = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

const STEPS = [
  { value: "ground", label: "1. Slab, footings and grid" },
  { value: "steel", label: "2. Columns, plates and beams" },
  { value: "shell", label: "3. Walls and roof" },
  { value: "door", label: "4. The door frame, worked from the wall" },
  { value: "blanks", label: "5. The frame's steel, laid flat" },
  { value: "sheets", label: "6. Three sheets" },
] as const;

const COLUMNS = [["A1", 1.5, 1.5], ["B1", 22.5, 1.5], ["B2", 22.5, 14.5], ["A2", 1.5, 14.5]] as const;
const MARK = "HM-26";
const DOOR_X = 8;
/** Clear ground beside the shop, where the flat steel lies. */
const YARD = { x: 48, y: -20, width: 18, depth: 9 };
/** The flat steel lies up on blocks, clear of the slab. */
const ON_BLOCKS = mm(55);
/** Columns stand on the footings, this far under the floor. */
const FOOTING_TOP = inch(-6);
const SOUTH_WALL = "shop-wall-1";
/** A shop's sizes are millimeters whatever the project's units are. */
const SHOP_MM = { units: "mm" as const, roundTo: 0.1, fixedUnits: true };

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    step: { type: "choice", label: "Step", default: "all", choices: [{ value: "all", label: "Everything" }, ...STEPS] },
    wall: { type: "quantity", kind: "length", unit: "mm", label: "Wall thickness", default: mm(124), min: mm(120), max: mm(220) },
  },
  notes: { publicNote: "Built a one-bay shop from bare ground, with its steel, one door frame worked from the wall, and three sheets." },
  run(ctx, { step, wall }) {
    const does = (name: (typeof STEPS)[number]["value"]) => step === "all" || step === name;
    // Every later step must use the existing physical wall and saved frame.
    // A stale default must not resize a door already placed by an earlier step.
    const frame = (): HollowMetalFrameInfo => {
      const host = ctx.model.ofKind("wall").find(({ id }) => id === SOUTH_WALL);
      if (!host || Math.abs(host.thickness - inMm(wall)) > 0.1) throw new Error("The shop wall is missing or has a different thickness. Use the saved wall thickness for this step.");
      const existing = ctx.model.ofKind("part_type").some(({ id }) => id === "shop-frame");
      const saved = existing ? building.hollowMetalFrameInputs(ctx, "shop-frame") : null;
      if (existing && (!saved || saved.mark !== MARK || !saved.wall || Math.abs(inMm(saved.wall) - host.thickness) > 0.1 || saved.depth || saved.throat)) {
        throw new Error("The saved shop frame cannot be reproduced from this wall. Use change-the-wall or repair the saved frame first.");
      }
      return building.hollowMetalFrame(ctx, saved ?? { id: "shop-frame", mark: MARK, hand: "RHR", wall });
    };

    if (does("ground")) {
      if (!ctx.model.levels().some((level) => level.name === "Level 1")) building.level(ctx, { id: "shop-level-1", name: "Level 1", elevation: ft(0) });
      building.level(ctx, { id: "shop-top-of-steel", name: "Top of steel", elevation: ft(11), buildingStory: false });
    }
    const level = ctx.model.levels().find(({ name }) => name === "Level 1")?.id;
    const steelLevel = ctx.model.levels().find(({ name }) => name === "Top of steel")?.id;
    if (!level || !steelLevel) {
      ctx.report("Start with the ground", "Run step 1 first: it makes the two levels.");
      return;
    }

    if (does("ground")) {
      const slab = building.floor(ctx, { id: "shop-slab", level, points: [at(-1, -1), at(25, -1), at(25, 17), at(-1, 17)], thickness: inch(6), material: "architecture.concrete_slab", mark: "SOG" });
      // The edge turns down all round. One run goes round a corner, so two of them close it.
      for (const edge of [0, 2]) building.slabEdge(ctx, slab, { id: `turned-down-${edge}`, edge, edges: 2, width: inch(12), depth: inch(12) });
      for (const [name, x, y] of COLUMNS) {
        building.footing(ctx, { id: `F-${name}`, level, at: at(x, y), width: ft(3), depth: ft(3), thickness: inch(12), baseOffset: FOOTING_TOP, mark: "F1" });
        // A pocket in the slab, so the plate sits on its footing. It is filled once the steel is plumb.
        building.floorOpening(ctx, { floor: slab, center: at(x, y), width: inch(18), depth: inch(18) });
      }
      const grid = (label: string, from: ReturnType<typeof at>, to: ReturnType<typeof at>) => building.grid(ctx, { id: `shop-grid-${label}`, level, label, from, to });
      grid("A", at(1.5, -4), at(1.5, 20));
      grid("B", at(22.5, -4), at(22.5, 20));
      grid("1", at(-4, 1.5), at(28, 1.5));
      grid("2", at(-4, 14.5), at(28, 14.5));
      ctx.report("Slab, square feet", Math.round(units.in_(building.planArea(ctx, slab).netArea, "ft2")));
    }

    if (does("steel")) {
      const plate = inch(0.75);
      for (const [name, x, y] of COLUMNS) {
        building.column(ctx, { id: `C-${name}`, level, at: at(x, y), baseOffset: inch(-6 + 0.75), topLevel: steelLevel, topOffset: inch(0), section: "W8X31", grade: "A992", mark: "C1" });
        anchorage.assembly(ctx, {
          id: `BP-${name}`, level, at: at(x, y), baseOffset: FOOTING_TOP, column: `C-${name}`, support: `F-${name}`,
          plate: { width: inch(14), depth: inch(14), thickness: plate, holeDiameter: inch(1), mark: "BP1", material: "plate, as specified" },
          rods: { diameter: inch(0.75), length: inch(14), embedment: inch(10), mark: "AR1", material: "rod, as specified", pattern: { nx: 2, ny: 2, spacingX: inch(10), spacingY: inch(10) } },
        });
      }
      const beam = (id: string, mark: string, section: string, from: ReturnType<typeof at>, to: ReturnType<typeof at>) => building.beam(ctx, { id, level: steelLevel, from, to, section, grade: "A992", mark });
      // Each stops short of the steel it meets. What joins them is not modeled.
      const column = 0.35, web = 0.12;
      beam("G-1", "G1", "W16X26", at(1.5 + column, 1.5), at(22.5 - column, 1.5));
      beam("G-2", "G1", "W16X26", at(1.5 + column, 14.5), at(22.5 - column, 14.5));
      for (const x of [1.5, 22.5]) beam(`B-${x}`, "B2", "W8X10", at(x, 1.5 + column), at(x, 14.5 - column));
      for (const x of [8.5, 15.5]) beam(`B-${x}`, "B1", "W8X10", at(x, 1.5 + web), at(x, 14.5 - web));
      const steel = checks.clashReport(ctx, { scope: "all", types: ["structure"], detail: "full" });
      ctx.report("Does the steel connect?", { findings: steel.total, says: steel.findings?.map(({ message }) => message) });
    }

    if (does("shell")) {
      building.walls(ctx, { id: "shop-wall", level, points: [at(0, 0), at(24, 0), at(24, 16), at(0, 16)], closed: true, thickness: wall, height: ft(11) });
      building.roof(ctx, { id: "shop-roof", level: steelLevel, form: "flat", points: [at(-1, -1), at(25, -1), at(25, 17), at(-1, 17)], thickness: inch(6), material: "architecture.standing_seam_metal" });
    }

    if (does("door")) {
      const made = frame();
      building.wallOpening(ctx, { id: "shop-door-hole", wall: SOUTH_WALL, along: ft(DOOR_X), width: made.holeWidth, height: made.holeHeight, sill: mm(0) });
      // Its origin is mid-opening on the pull face, which is outside here.
      equipment.place(ctx, { id: "shop-door", level, type: made.opening, mark: MARK, at: { x: ft(DOOR_X), y: mm(-inMm(made.wallCenter)) } });
      ctx.report("The frame, from the wall", { wall: inMm(wall), throat: inMm(made.throat), depth: inMm(made.depth), blank: inMm(made.blankWidth), hole: `${inMm(made.holeWidth)} x ${inMm(made.holeHeight)}` });
      ctx.report("What the door meets", checks.clashes(ctx, { ids: ["shop-door"], involving: true, scope: "all", types: ["hard"] }).map(({ message }) => message));
      ctx.report("Check with the shop", made.notes);
    }

    if (does("blanks")) {
      building.floor(ctx, { id: "shop-yard", level, points: [at(YARD.x, YARD.y), at(YARD.x + YARD.width, YARD.y), at(YARD.x + YARD.width, YARD.y + YARD.depth), at(YARD.x, YARD.y + YARD.depth)], thickness: inch(4), mark: "YARD" });
      // The members one under another. Each kind of loose piece has a column of its own. The cut list counts what lies here.
      const { members, loose } = laidOut(frame());
      for (const { piece, x, y, n } of [...members, ...loose]) equipment.place(ctx, { id: `shop-flat-${piece.mark}-${n}`, level, type: piece.type, mark: piece.mark, at: { x: mm(x), y: mm(y) }, height: ON_BLOCKS });
      ctx.report("Pieces of steel laid flat", members.length + loose.length);
    }

    if (does("sheets")) {
      const made = frame();
      const plan = documents.planView(ctx, { id: "shop-plan", level, name: "Floor plan", scale: 32, hideDrafting: ["callouts"], crop: { from: at(-5.5, -6), to: at(29, 21.5) } });
      documents.autoDimension(ctx, { view: plan, elements: ["shop-grid-A", "shop-grid-B"], mode: "chain", direction: "horizontal" });
      // Tied to the wall's two faces, so it follows the wall by itself.
      drafting.dimension(ctx, { id: "shop-plan-wall", view: plan, from: at(12, 0), to: at(12, 0.1), kind: "linear", direction: "vertical", offset: mm(-9), prefix: "WALL ", refs: [{ elementId: SOUTH_WALL, anchor: "edge_right" }, { elementId: SOUTH_WALL, anchor: "edge_left" }], style: SHOP_MM });
      const section = documents.sectionView(ctx, { id: "shop-section", name: "Section through the door", referencingView: plan, from: at(DOOR_X - 1.2, -4), to: at(DOOR_X - 1.2, 20), scale: 32, crop: { from: at(0.5, -2.5), to: at(23.5, 12.5) } });
      const south = documents.elevationView(ctx, { id: "shop-south", name: "South elevation", referencingView: plan, from: at(-2, -6), to: at(26, -6), scale: 32, crop: { from: at(0, -0.02), to: at(28, 12.5) } });
      const whole = documents.view3d(ctx, { id: "shop-3d", name: "The shop", lookFrom: "south_east", projection: "orthographic", fitElements: ["shop-slab", "shop-roof"], showCropBox: false });
      documents.setView(ctx, whole, { visualStyle: "hidden_line" });

      const framing = documents.planView(ctx, { id: "shop-framing", level: steelLevel, name: "Roof framing", scale: 32, discipline: "structure", hideDrafting: ["callouts"], viewBottom: ft(-3), viewDepth: ft(0), cutHeight: ft(1), hideElements: ["shop-roof"], crop: { from: at(-5.5, -6), to: at(29, 21.5) } });
      const bare = documents.view3d(ctx, { id: "shop-steel-3d", name: "Slab and steel", lookFrom: "south_east", projection: "orthographic", fitElements: ["shop-slab", "shop-roof"], showCropBox: false });
      documents.setView(ctx, bare, { visualStyle: "shaded_edges", hideElements: ["shop-roof", "shop-door", ...ctx.model.ofKind("wall").map(({ id }) => id)] });
      const steelList = documents.schedule(ctx, { id: "shop-steel-list", name: "Steel, one row for each piece", classes: ["struct.beam", "struct.column"], columns: ["mark", "section", "qto.length"], sort: ["mark"], itemize: true, totals: true });
      const { anchorRods, basePlates } = anchorage.schedules(ctx, { anchorRods: "shop-rods", basePlates: "shop-plates" });

      const x0 = inMm(ft(DOOR_X)), jambX = x0 + inMm(made.holeWidth) / 2;
      const jamb = documents.planView(ctx, { id: "shop-jamb", level, name: "Jamb in the wall", scale: 1, detailLevel: "fine", hideDrafting: ["callouts", "part_marks"], crop: { from: { x: mm(jambX - 85), y: mm(-inMm(made.depth) / 2 - 8) }, to: { x: mm(jambX + 122), y: mm(inMm(made.depth) / 2 + 8) } } });
      jambDimensions(ctx, jamb, jambX, inMm(wall), made);
      const front = documents.elevationView(ctx, { id: "shop-door-front", name: `${MARK}, from outside`, referencingView: plan, from: at(DOOR_X - 2.5, -3), to: at(DOOR_X + 2.5, -3), scale: 12, crop: { from: at(0, -0.3), to: at(5, 7.8) } });
      documents.setView(ctx, front, { hideElements: [level, steelLevel], detailLevel: "fine" });
      const flat = documents.planView(ctx, { id: "shop-flats", level, name: "Laid flat, visible side up", scale: 10, detailLevel: "fine", hideDrafting: ["callouts", "part_marks"], crop: { from: { x: mm(inMm(ft(YARD.x)) + 80), y: mm(inMm(ft(YARD.y)) + 250) }, to: { x: mm(inMm(ft(YARD.x)) + 5200), y: mm(inMm(ft(YARD.y + YARD.depth)) - 60) } } });
      const { members, loose } = laidOut(made);
      // One live tag over the first of each kind.
      for (const { piece, x, y, n } of [...members, ...loose]) if (n === 1) documents.tag(ctx, { view: flat, element: `shop-flat-${piece.mark}-1`, fields: ["mark"], at: { x: mm(x + (inMm(piece.length) > 500 ? 130 : inMm(piece.length) / 2)), y: mm(y + (inMm(piece.length) > 500 ? 440 : inMm(piece.width) + 45)) }, leader: false });
      const cut = documents.schedule(ctx, {
        id: "shop-cut-list", name: `Cut list, one ${MARK} frame`, classes: ["gen.generic_model"], itemize: false, sort: ["type_mark"],
        columns: ["type_mark", "count", "param.hm_piece", "param.hm_steel", "param.hm_width", "param.hm_length", "param.hm_mass"],
        filters: [{ path: "family", op: "equals", value: "Hollow metal piece" }, { path: "type_mark", op: "in", value: made.pieces.map(({ mark }) => mark) }],
      });
      const fromEdge = ({ flat: span }: HollowMetalFrameInfo["preps"][number]) => (span ? `${inMm(span[0])} to ${inMm(span[1])}` : "");
      const preps = documents.staticTable(ctx, {
        id: "shop-preps", name: "Holes and seats, millimeters",
        columns: [{ key: "id", label: "Prep" }, { key: "what", label: "For" }, { key: "up", label: "Center, from floor" }, { key: "high", label: "Height" }, { key: "flat", label: "On the flat, from edge" }],
        rows: made.preps.map((prep) => ({ id: prep.id, what: prep.what, up: inMm(prep.fromFloor), high: inMm(prep.height), flat: fromEdge(prep) })),
      });

      const a = documents.sheet(ctx, { id: "shop-sheet-a", number: "A-101", name: "PLAN, SECTION AND ELEVATION" });
      const s = documents.sheet(ctx, { id: "shop-sheet-s", number: "S-101", name: "STEEL FRAMING AND LISTS" });
      const h = documents.sheet(ctx, { id: "shop-sheet-h", number: "HM-101", name: "HOLLOW METAL FRAME, SHOP DRAWING" });
      documents.place(ctx, s, framing, paper(210, 170));
      documents.place(ctx, s, bare, paper(210, 415), 50);
      documents.place(ctx, s, steelList, paper(600, 110));
      documents.place(ctx, s, basePlates, paper(600, 235));
      documents.place(ctx, s, anchorRods, paper(600, 320));
      documents.place(ctx, h, jamb, paper(140, 160));
      documents.place(ctx, h, front, paper(345, 145));
      documents.place(ctx, h, flat, paper(285, 445));
      documents.place(ctx, h, cut, paper(635, 110));
      documents.place(ctx, h, preps, paper(635, 290));

      documents.place(ctx, a, plan, paper(210, 170));
      documents.place(ctx, a, whole, paper(210, 415), 50);
      documents.place(ctx, a, section, paper(600, 150));
      documents.place(ctx, a, south, paper(600, 400));
      drafting.note(ctx, { view: s, at: paper(470, 395), width: mm(260), text: "Sizes are typed in to draw with. Nothing here is designed: no loads and no code check.\nThis is a framing plan with lists. It is not a steel shop drawing: joints between the pieces are not modeled." });
      drafting.note(ctx, { view: h, at: paper(560, 395), width: mm(200), text: `The frame is worked out from the wall. Millimeters.\n${made.notes.join("\n")}` });

      ctx.report("Cut list", documents.scheduleRows(ctx, cut).rows.map(({ display }) => display));
      ctx.report("Steel list", documents.scheduleRows(ctx, steelList).rows.map(({ display }) => display));
      const found = checks.clashReport(ctx, { scope: "all" });
      ctx.report("Whole-model check", { by_rule: found.by_rule, by_severity: found.by_severity });
    }
    ctx.label(step === "all" ? "One-bay shop, from bare ground to shop drawings" : `One-bay shop, ${STEPS.find(({ value }) => value === step)?.label ?? step}`);
  },
});

type Piece = HollowMetalFrameInfo["pieces"][number];
interface Laid { readonly piece: Piece; readonly x: number; readonly y: number; readonly n: number }

/** Where each piece lies in the yard, in millimeters from project zero. */
function laidOut({ pieces }: HollowMetalFrameInfo): { readonly members: readonly Laid[]; readonly loose: readonly Laid[] } {
  const left = inMm(ft(YARD.x)) + 200, top = inMm(ft(YARD.y + YARD.depth)) - 200;
  const members: Laid[] = [], loose: Laid[] = [];
  // Rows and columns keep room for the widest wall this script takes, so a changed frame stays where it lay.
  let y = top, x = left + 2500, down = top;
  for (const piece of pieces) {
    const long = inMm(piece.length), wide = inMm(piece.width);
    if (long > 500) {
      members.push({ piece, x: left, y: y - 480, n: 1 });
      y -= 620;
      continue;
    }
    // Under the last kind, or at the top of the next column when there is no room left.
    const step = wide + 30, high = piece.qty * step + 90;
    if (down - high < top - 1900) {
      x += 480;
      down = top;
    }
    for (let n = 1; n <= piece.qty; n++) loose.push({ piece, x, y: down - 60 - n * step, n });
    down -= high;
  }
  return { members, loose };
}

type Script = Parameters<typeof building.level>[0];

/** What the wall, the throat and the whole frame measure. A placed part has no faces to tie to, so the script draws these from the same numbers. */
function jambDimensions(ctx: Script, view: string, x: number, wall: number, made: HollowMetalFrameInfo): void {
  const depth = inMm(made.depth), throat = inMm(made.throat);
  for (const [name, across, out] of [["WALL", wall, 14], ["THROAT", throat, 38], ["DEPTH", depth, 62]] as const) {
    drafting.dimension(ctx, { id: `${view}-${name.toLowerCase()}`, view, from: { x: mm(x + 30), y: mm(-across / 2) }, to: { x: mm(x + 30), y: mm(across / 2) }, kind: "linear", direction: "vertical", offset: mm(-out), prefix: `${name} `, style: SHOP_MM });
  }
}
