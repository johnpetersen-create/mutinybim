// SPDX-License-Identifier: Apache-2.0
/**
 * A warehouse starter: a single-storey warehouse of repeated bays, built from
 * a rule table and the values the person gives, with a trace of which one set
 * each value it wrote.
 *
 * Each rule has an id, a value and a source: the firm's standard (`firm`), a
 * code (`code`, with a citation for that value) or a rule of thumb.
 * A value the person gives for a rule's id always wins over the rule; leave a
 * quantity at 0 to use the rule. The firm values and rules of thumb below are
 * demo values, not any firm's standard, and nothing here claims code
 * compliance.
 *
 * The starter draws the grid, one dock wall and one back wall per bay with a
 * dock door in each, the two end walls, a line of interior columns, and an
 * office in the back corner of the first bay, its room traced from its walls
 * with the office space use (officeRoom false leaves the room out). Every
 * value it sets (a wall's length, height and thickness, a door's width and
 * height, a column's height and size, the office's use) is recorded with
 * `s.set`. `s.finish()` checks each one against
 * the model (a wall built at another height stops the script) and stamps each
 * element with its trace, so `starters.read` and the live rule trace schedule
 * read it back later, and say which values someone has changed since.
 *
 * Ids are stable (`<prefix>-…`), so a second run with the same values on a
 * fresh model builds the same model, and a changed value changes only what it
 * sets.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- warehouse-bay-starter`. On the
 * Showcase, give an origin far from the campus (originX: units.ft(-2000)).
 */
import { building, defineScript, starters, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
type Length = ReturnType<typeof ft>;

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {
    bays: { type: "number", label: "Bays", integer: true, min: 1, max: 12, default: 4 },
    bayWidth: { type: "quantity", kind: "length", unit: "ft", label: "Bay width (0 uses the firm's rule)", min: 0, default: 0 },
    clearHeight: { type: "quantity", kind: "length", unit: "ft", label: "Nominal height (0 uses the firm's rule)", min: 0, default: 0 },
    originX: { type: "quantity", kind: "length", unit: "ft", label: "Corner east", default: 0 },
    originY: { type: "quantity", kind: "length", unit: "ft", label: "Corner north", default: 0 },
    prefix: { type: "text", label: "Id prefix", maxLength: 40, default: "wh" },
    officeRoom: { type: "boolean", label: "Trace the office as a room with the office use", default: true },
  },
  run(ctx, p) {
    ctx.label(`Warehouse starter: ${p.bays} bays with a dock door each and an office, and the rule trace`);
    ctx.note({ publicNote: "Lay out a warehouse from the warehouse starter's rule table, with the values the person gave, and stamp which rule or given value set each value." });
    const rules = starters.rules([
      { id: "bay.width", value: ft(40), source: "firm", label: "Bay width" },
      { id: "bay.depth", value: ft(120), source: "firm", label: "Building depth" },
      { id: "bay.clear_height", value: ft(32), source: "firm", label: "Nominal maximum wall and column height" },
      { id: "wall.thickness", value: inch(8), source: "firm", label: "Tilt-up panel" },
      { id: "dock.door_width", value: ft(9), source: "rule_of_thumb" },
      { id: "dock.door_height", value: ft(10), source: "rule_of_thumb" },
      { id: "column.size", value: inch(12), source: "rule_of_thumb" },
      { id: "office.width", value: ft(20), source: "firm" },
      { id: "office.depth", value: ft(15), source: "firm" },
      { id: "office.wall_height", value: ft(10), source: "firm" },
      { id: "partition.thickness", value: inch(5), source: "rule_of_thumb" },
      { id: "office.door_width", value: ft(3), source: "rule_of_thumb" },
      { id: "office.door_height", value: ft(7), source: "rule_of_thumb" },
      { id: "office.use", value: "office_space", source: "firm", label: "Office use chosen by the firm" },
    ]);
    // A quantity left at 0 is not given: the rule answers. Anything else is the person's value and wins.
    const givenLength = (m: Length) => (m.value > 0 ? m : undefined);
    const s = starters.begin(ctx, {
      starter: "warehouse_bay",
      rules,
      given: { "bay.count": p.bays, "bay.width": givenLength(p.bayWidth), "bay.clear_height": givenLength(p.clearHeight) },
    });
    const len = (id: string) => s.value(id) as Length;
    const mm = (id: string) => units.in_(len(id), "mm");
    const x0 = units.in_(p.originX, "mm");
    const y0 = units.in_(p.originY, "mm");
    const at = (x: number, y: number) => ({ x: units.mm(x0 + x), y: units.mm(y0 + y) });
    const id = (what: string) => `${p.prefix}-${what}`;

    const bays = s.value("bay.count") as number;
    const W = mm("bay.width");
    const D = mm("bay.depth");
    const OW = mm("office.width");
    // The partitions stay even when officeRoom is false. In a single bay the east partition
    // and the end wall run side by side, so their centre lines must also allow for both faces.
    const minWidth = OW + (bays === 1 ? (mm("partition.thickness") + mm("wall.thickness")) / 2 : 0);
    if (W < minWidth) throw new Error(`Increase bayWidth to at least ${minWidth.toFixed(1)} mm to fit the office in the first bay.`);
    const minHeight = Math.max(mm("dock.door_height"), mm("office.wall_height"));
    if (mm("bay.clear_height") < minHeight) throw new Error(`Increase clearHeight to at least ${minHeight} mm to fit the dock doors and office walls.`);

    // The model's Level 1 when it has one, else its first level, else a new one.
    const levels = ctx.model.levels();
    const level = (levels.find((l) => l.name === "Level 1") ?? levels[0])?.id ?? building.level(ctx, { id: id("level-1"), name: "Level 1", elevation: ft(0) });
    const wall = (what: string, from: [number, number], to: [number, number], lengthId: string, heightId: string, thicknessId: string) => {
      const wallId = building.wall(ctx, { level, from: at(...from), to: at(...to), height: len(heightId), thickness: len(thicknessId), id: id(what) });
      s.set(wallId, "length", lengthId);
      s.set(wallId, "height", heightId);
      s.set(wallId, "thickness", thicknessId);
      return wallId;
    };

    // Grid labels are unique in a model, so they carry the prefix: WH-1, WH-2… at the bay edges; WH-A at the docks, WH-B through the columns, WH-C at the back.
    const tag = p.prefix.toUpperCase();
    for (let i = 0; i <= bays; i++) building.grid(ctx, { level, from: at(i * W, -3000), to: at(i * W, D + 3000), label: `${tag}-${i + 1}`, id: id(`grid-${i + 1}`) });
    for (const [n, y] of [["A", 0], ["B", D / 2], ["C", D]] as const) building.grid(ctx, { level, from: at(-3000, y), to: at(bays * W + 3000, y), label: `${tag}-${n}`, id: id(`grid-${n}`) });

    // The dock wall and back wall of each bay, a dock door in the middle of each dock wall.
    for (let i = 0; i < bays; i++) {
      const dock = wall(`dock-wall-${i + 1}`, [i * W, 0], [(i + 1) * W, 0], "bay.width", "bay.clear_height", "wall.thickness");
      wall(`back-wall-${i + 1}`, [(i + 1) * W, D], [i * W, D], "bay.width", "bay.clear_height", "wall.thickness");
      const door = building.door(ctx, { wall: dock, along: units.mm(W / 2 - mm("dock.door_width") / 2), width: len("dock.door_width"), height: len("dock.door_height"), operation: "ROLLINGUP", mark: `D${i + 1}`, id: id(`dock-door-${i + 1}`) });
      s.set(door, "width", "dock.door_width");
      s.set(door, "height", "dock.door_height");
    }
    wall("end-wall-west", [0, D], [0, 0], "bay.depth", "bay.clear_height", "wall.thickness");
    wall("end-wall-east", [bays * W, 0], [bays * W, D], "bay.depth", "bay.clear_height", "wall.thickness");

    // Interior columns where the numbered lines cross line B.
    for (let i = 1; i < bays; i++) {
      const col = building.column(ctx, { level, at: at(i * W, D / 2), width: len("column.size"), depth: len("column.size"), height: len("bay.clear_height"), id: id(`column-b${i + 1}`) });
      s.set(col, "height", "bay.clear_height");
      s.set(col, "width", "column.size");
      s.set(col, "depth", "column.size");
    }

    // The office in the back corner of the first bay: two partitions, a door, and (unless officeRoom is false) the room traced from its walls.
    const OD = mm("office.depth");
    wall("office-wall-east", [OW, D], [OW, D - OD], "office.depth", "office.wall_height", "partition.thickness");
    const front = wall("office-wall-south", [OW, D - OD], [0, D - OD], "office.width", "office.wall_height", "partition.thickness");
    const officeDoor = building.door(ctx, { wall: front, along: units.mm(OW / 2 - mm("office.door_width") / 2), width: len("office.door_width"), height: len("office.door_height"), mark: "O1", id: id("office-door") });
    s.set(officeDoor, "width", "office.door_width");
    s.set(officeDoor, "height", "office.door_height");
    if (p.officeRoom) {
      const room = building.spaceInWalls(ctx, { level, inside: at(OW / 2, D - OD / 2), number: `${tag}-101`, name: "Office", use: s.value("office.use") as string, id: id("office") });
      s.set(room, "use", "office.use");
    }

    // Check every traced value against the model and stamp each element with its trace.
    const done = s.finish();
    ctx.report("Rules", done.rules.map((r) => ({ rule: r.id, from: r.source, value: r.text, set: r.set, ...(r.overridden ? { overridden: true } : {}) })));
    ctx.report("Rule trace", done.trace.map((t) => ({ element: t.elementId, field: t.field, value: t.text, from: t.from, basis: t.basis.maturity })));
  },
});
