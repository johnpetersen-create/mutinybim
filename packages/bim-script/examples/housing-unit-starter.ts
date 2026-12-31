// SPDX-License-Identifier: Apache-2.0
/**
 * A housing unit starter: a repeatable one-bedroom apartment (entry foyer,
 * living/kitchen, bedroom, and bath) built from a rule table and the values
 * the person gives, with a trace of which one set each value it wrote.
 *
 * Each rule has an id, a value and a source: the firm's standard (`firm`), a
 * code (`code`, with a citation from `building.spaceUses`) or a rule of thumb
 * (`rule_of_thumb`). A value the person gives for a rule's id always wins over
 * the rule; leave a quantity at 0 to use the rule. The firm values and rules of
 * thumb below are illustrative demo values, not any firm's standard, and
 * nothing here claims code compliance or professional design review.
 *
 * Every traced dimension and space use (wall lengths, heights and thicknesses,
 * floor slab thickness, ceiling height, door and window sizes, entry space use)
 * is recorded with `s.set`. `s.finish()` verifies each value against the model
 * and stamps each element under `architecture.starter_trace`, so
 * `starters.read`, `starters.unconfirmedValues`, the opt-in
 * `starter-assumed-values` lint rule, and the live rule trace schedule read it
 * back and track later edits.
 *
 * Ids are stable (`<prefix>-…`), so running twice with the same inputs on an
 * empty model produces the same model. When run on an existing model such as
 * Showcase with origin left at (0, 0), the unit places clear of existing
 * geometry.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- housing-unit-starter`.
 */
import { building, defineScript, starters, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
type Length = ReturnType<typeof ft>;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "space"] },
  parameters: {
    livingWidth: { type: "quantity", kind: "length", unit: "ft", label: "Living/entry bay width (0 uses the firm's rule)", min: 0, default: 0 },
    bedroomWidth: { type: "quantity", kind: "length", unit: "ft", label: "Bedroom/bath bay width (0 uses the firm's rule)", min: 0, default: 0 },
    livingDepth: { type: "quantity", kind: "length", unit: "ft", label: "Living/bedroom depth (0 uses the firm's rule)", min: 0, default: 0 },
    entryDepth: { type: "quantity", kind: "length", unit: "ft", label: "Entry/bath band depth (0 uses the firm's rule)", min: 0, default: 0 },
    ceilingHeight: { type: "quantity", kind: "length", unit: "ft", label: "Ceiling height (0 uses the firm's rule)", min: 0, default: 0 },
    originX: { type: "quantity", kind: "length", unit: "ft", label: "Corner east (0 auto-clears existing geometry)", default: 0 },
    originY: { type: "quantity", kind: "length", unit: "ft", label: "Corner north (0 auto-clears existing geometry)", default: 0 },
    prefix: { type: "text", label: "Id prefix", maxLength: 40, default: "hu" },
    rooms: { type: "boolean", label: "Trace living/kitchen, bedroom, bath, and entry rooms from walls", default: true },
  },
  run(ctx, p) {
    ctx.label("Housing unit starter: repeatable 1-bedroom unit with walls, openings, floor, ceiling, rooms, and rule trace");
    ctx.note({ publicNote: "Lay out a repeatable 1-bedroom housing unit from a sourced rule table with person overrides and stamp every traced field." });

    const spaceUses = building.spaceUses(ctx);
    const corridorUse = spaceUses.find((u) => u.id === "corridor");
    const corridorCite = corridorUse?.ventilationCite ?? "IMC 2021 Table 403.3.1.1 (not verified)";
    const dwellingUse = spaceUses.find((u) => u.id === "dwelling_unit");

    const rules = starters.rules([
      { id: "bedroom.width", value: ft(12), source: "firm", label: "Bedroom and bath bay width" },
      { id: "living.width", value: ft(16), source: "firm", label: "Living/kitchen and entry bay width" },
      { id: "living.depth", value: ft(16), source: "firm", label: "Living/kitchen and bedroom depth" },
      { id: "entry.depth", value: ft(8), source: "firm", label: "Entry and bath band depth" },
      { id: "unit.wall_height", value: ft(10), source: "firm", label: "Floor-to-deck wall height" },
      { id: "unit.ceiling_height", value: ft(9), source: "firm", label: "Finished ceiling height" },
      { id: "wall.thickness", value: inch(8), source: "firm", label: "Exterior and demising wall thickness" },
      { id: "partition.thickness", value: inch(5), source: "rule_of_thumb", label: "Interior partition thickness" },
      { id: "slab.thickness", value: inch(6), source: "rule_of_thumb", label: "Floor slab thickness" },
      { id: "entry.door_width", value: ft(3), source: "firm", label: "Unit entry door width" },
      { id: "entry.door_height", value: ft(7), source: "rule_of_thumb", label: "Unit entry door height" },
      { id: "interior.door_width", value: inch(32), source: "rule_of_thumb", label: "Interior door width" },
      { id: "interior.door_height", value: inch(80), source: "rule_of_thumb", label: "Interior door height" },
      { id: "window.width", value: ft(4), source: "rule_of_thumb", label: "Exterior daylight window width" },
      { id: "window.height", value: ft(5), source: "rule_of_thumb", label: "Exterior daylight window height" },
      { id: "window.sill", value: ft(3), source: "rule_of_thumb", label: "Exterior window sill height" },
      { id: "entry.use", value: "corridor", source: "code", cite: corridorCite, label: "Entry circulation use from building.spaceUses" },
    ]);

    const givenLength = (m: Length) => (m.value > 0 ? m : undefined);
    const s = starters.begin(ctx, {
      starter: "housing_unit",
      rules,
      given: {
        "living.width": givenLength(p.livingWidth),
        "bedroom.width": givenLength(p.bedroomWidth),
        "living.depth": givenLength(p.livingDepth),
        "entry.depth": givenLength(p.entryDepth),
        "unit.ceiling_height": givenLength(p.ceilingHeight),
      },
    });

    const len = (key: string) => s.value(key) as Length;
    const mm = (key: string) => units.in_(len(key), "mm");
    const hasExisting = ctx.model.ofKind("wall").length > 0 || ctx.model.ofKind("space").length > 0;
    const autoClear = hasExisting && p.originX.value === 0 && p.originY.value === 0;
    const x0 = units.in_(autoClear ? ft(-1600) : p.originX, "mm");
    const y0 = units.in_(autoClear ? ft(-1600) : p.originY, "mm");
    const at = (x: number, y: number) => ({ x: units.mm(x0 + x), y: units.mm(y0 + y) });
    const id = (what: string) => `${p.prefix}-${what}`;
    const tag = p.prefix.toUpperCase();

    const wBed = mm("bedroom.width");
    const wLiv = mm("living.width");
    const dLiv = mm("living.depth");
    const dEnt = mm("entry.depth");
    const W = wBed + wLiv;
    const D = dEnt + dLiv;

    const minBedW = Math.max(mm("window.width") + 1200, units.in_(ft(8), "mm"));
    if (wBed < minBedW) throw new Error(`Increase bedroomWidth to at least ${minBedW.toFixed(0)} mm to fit the bedroom window and bath.`);
    const minLivW = Math.max(2 * mm("window.width") + 1800, mm("entry.door_width") + 1200, units.in_(ft(10), "mm"));
    if (wLiv < minLivW) throw new Error(`Increase livingWidth to at least ${minLivW.toFixed(0)} mm to fit the living windows and entry door.`);
    const minLivD = Math.max(mm("interior.door_width") + 1200, units.in_(ft(10), "mm"));
    if (dLiv < minLivD) throw new Error(`Increase livingDepth to at least ${minLivD.toFixed(0)} mm to fit the bedroom and living rooms.`);
    const minEntD = Math.max(mm("interior.door_width") + 900, units.in_(ft(6), "mm"));
    if (dEnt < minEntD) throw new Error(`Increase entryDepth to at least ${minEntD.toFixed(0)} mm to fit the bath and entry doors.`);
    const minWallH = Math.max(mm("unit.ceiling_height"), mm("entry.door_height"), mm("window.sill") + mm("window.height"));
    if (mm("unit.wall_height") < minWallH) {
      throw new Error(`unit.wall_height (${mm("unit.wall_height").toFixed(0)} mm) is lower than the ceiling or openings (${minWallH.toFixed(0)} mm). Lower ceilingHeight or raise the wall height rule.`);
    }

    const levels = ctx.model.levels();
    const level = (levels.find((l) => l.name === "Level 1") ?? levels[0])?.id ?? building.level(ctx, { id: id("level-1"), name: "Level 1", elevation: ft(0) });

    // Column/bay grids carrying the prefix so labels remain unique across models.
    for (const [n, x] of [["1", 0], ["2", wBed], ["3", W]] as const) {
      building.grid(ctx, { level, from: at(x, -1800), to: at(x, D + 1800), label: `${tag}-${n}`, id: id(`grid-${n}`) });
    }
    for (const [n, y] of [["A", 0], ["B", dEnt], ["C", D]] as const) {
      building.grid(ctx, { level, from: at(-1800, y), to: at(W + 1800, y), label: `${tag}-${n}`, id: id(`grid-${n}`) });
    }

    // Floor slab covering the unit footprint.
    const floorId = building.floor(ctx, {
      level,
      points: [at(0, 0), at(W, 0), at(W, D), at(0, D)],
      thickness: len("slab.thickness"),
      id: id("floor"),
    });
    s.set(floorId, "thickness", "slab.thickness");

    const wall = (what: string, from: [number, number], to: [number, number], lengthId: string, thicknessId: string) => {
      const wallId = building.wall(ctx, { level, from: at(...from), to: at(...to), height: len("unit.wall_height"), thickness: len(thicknessId), id: id(what) });
      s.set(wallId, "length", lengthId);
      s.set(wallId, "height", "unit.wall_height");
      s.set(wallId, "thickness", thicknessId);
      return wallId;
    };

    // Perimeter corridor, demising, and exterior daylight walls.
    wall("corridor-wall-west", [0, 0], [wBed, 0], "bedroom.width", "wall.thickness");
    const entryWall = wall("corridor-wall-east", [wBed, 0], [W, 0], "living.width", "wall.thickness");
    const northLiving = wall("exterior-wall-east", [W, D], [wBed, D], "living.width", "wall.thickness");
    const northBedroom = wall("exterior-wall-west", [wBed, D], [0, D], "bedroom.width", "wall.thickness");
    wall("demising-wall-west-south", [0, dEnt], [0, 0], "entry.depth", "wall.thickness");
    wall("demising-wall-west-north", [0, D], [0, dEnt], "living.depth", "wall.thickness");
    wall("demising-wall-east-south", [W, 0], [W, dEnt], "entry.depth", "wall.thickness");
    wall("demising-wall-east-north", [W, dEnt], [W, D], "living.depth", "wall.thickness");

    // Interior partitions dividing Entry, Bath, Living/Kitchen, and Bedroom.
    wall("partition-bath-north", [0, dEnt], [wBed, dEnt], "bedroom.width", "partition.thickness");
    const entryToLiving = wall("partition-entry-north", [wBed, dEnt], [W, dEnt], "living.width", "partition.thickness");
    const bathWall = wall("partition-bath-east", [wBed, 0], [wBed, dEnt], "entry.depth", "partition.thickness");
    const bedroomWall = wall("partition-bedroom-east", [wBed, dEnt], [wBed, D], "living.depth", "partition.thickness");

    // Doors: unit entry, living passage, bath, and bedroom.
    const placeDoor = (what: string, host: string, alongMm: number, wKey: string, hKey: string, mark: string) => {
      const doorId = building.door(ctx, { wall: host, along: units.mm(alongMm), width: len(wKey), height: len(hKey), mark, id: id(what) });
      s.set(doorId, "width", wKey);
      s.set(doorId, "height", hKey);
      return doorId;
    };
    placeDoor("entry-door", entryWall, wLiv / 2 - mm("entry.door_width") / 2, "entry.door_width", "entry.door_height", `${tag}-D1`);
    placeDoor("living-door", entryToLiving, wLiv / 2 - mm("interior.door_width") / 2, "interior.door_width", "interior.door_height", `${tag}-D2`);
    placeDoor("bath-door", bathWall, dEnt / 2 - mm("interior.door_width") / 2, "interior.door_width", "interior.door_height", `${tag}-D3`);
    placeDoor("bedroom-door", bedroomWall, dLiv / 2 - mm("interior.door_width") / 2, "interior.door_width", "interior.door_height", `${tag}-D4`);

    // Exterior daylight windows on the north facade.
    const placeWindow = (what: string, host: string, alongMm: number, mark: string) => {
      const winId = building.window(ctx, {
        wall: host,
        along: units.mm(alongMm),
        width: len("window.width"),
        height: len("window.height"),
        sill: len("window.sill"),
        mark,
        id: id(what),
      });
      s.set(winId, "width", "window.width");
      s.set(winId, "height", "window.height");
      return winId;
    };
    const winW = mm("window.width");
    placeWindow("window-bedroom", northBedroom, wBed / 2 - winW / 2, `${tag}-W1`);
    placeWindow("window-living-east", northLiving, wLiv / 3 - winW / 2, `${tag}-W2`);
    placeWindow("window-living-west", northLiving, (2 * wLiv) / 3 - winW / 2, `${tag}-W3`);

    // Unit ceiling at the traced finished ceiling height.
    const ceilingId = building.ceiling(ctx, {
      level,
      outline: [at(0, 0), at(W, 0), at(W, D), at(0, D)],
      height: len("unit.ceiling_height"),
      id: id("ceiling"),
    });
    s.set(ceilingId, "height", "unit.ceiling_height");

    // Rooms traced from walls.
    if (p.rooms) {
      const entryRoom = building.spaceInWalls(ctx, {
        level,
        inside: at(wBed + wLiv / 2, dEnt / 2),
        number: `${tag}-101`,
        name: "Entry",
        use: s.value("entry.use") as string,
        id: id("entry"),
      });
      s.set(entryRoom, "use", "entry.use");
      building.spaceInWalls(ctx, {
        level,
        inside: at(wBed + wLiv / 2, dEnt + dLiv / 2),
        number: `${tag}-102`,
        name: "Living / Kitchen",
        ...(dwellingUse ? { use: dwellingUse.id } : {}),
        id: id("living"),
      });
      building.spaceInWalls(ctx, {
        level,
        inside: at(wBed / 2, dEnt + dLiv / 2),
        number: `${tag}-103`,
        name: "Bedroom",
        ...(dwellingUse ? { use: dwellingUse.id } : {}),
        id: id("bedroom"),
      });
      building.spaceInWalls(ctx, {
        level,
        inside: at(wBed / 2, dEnt / 2),
        number: `${tag}-104`,
        name: "Bath",
        id: id("bath"),
      });
    }

    const done = s.finish();
    const unconfirmed = done.trace.filter((t) => t.source === "rule_of_thumb");
    ctx.report("Rules", done.rules.map((r) => ({ rule: r.id, from: r.source, ...(r.cite ? { cite: r.cite } : {}), value: r.text, set: r.set, ...(r.overridden ? { overridden: true } : {}) })));
    ctx.report("Rule trace", done.trace.map((t) => ({ element: t.elementId, field: t.field, value: t.text, from: t.from, source: t.source, basis: t.basis.maturity })));
    ctx.report("Space uses", {
      entry: corridorUse ? { id: corridorUse.id, name: corridorUse.name, outdoorAirCfmPerFt2: corridorUse.outdoorAirCfmPerFt2 ?? null, cite: corridorUse.ventilationCite ?? null } : null,
      residentialNote: dwellingUse
        ? `Using firm space use "${dwellingUse.id}" for Living / Kitchen and Bedroom.`
        : "Built-in building.spaceUses carries no residential dwelling-unit row yet; Living / Kitchen, Bedroom, and Bath are placed without an invented code use.",
    });
    ctx.report("Unconfirmed rule-of-thumb count", {
      count: unconfirmed.length,
      note: "Run starters.unconfirmedValues(ctx) with reads: { all: true } before issue to audit every remaining assumed or rule_of_thumb value.",
    });
  },
});
