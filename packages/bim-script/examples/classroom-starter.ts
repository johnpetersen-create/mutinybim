// SPDX-License-Identifier: Apache-2.0
/**
 * A classroom starter: a repeatable instruction classroom bay with an optional
 * coat/storage alcove, corridor wall and entry door, exterior daylight wall
 * with windows, floor slab, ACT ceiling, and rooms using `building.spaceUses`
 * education and storage citations, built from a sourced rule table and the
 * values the person gives.
 *
 * Each rule has an id, a value and a source: the firm's standard (`firm`), a
 * code (`code`, with a citation read directly from `building.spaceUses`) or a
 * rule of thumb (`rule_of_thumb`). A value the person gives for a rule's id
 * always wins over the rule; leave a quantity at 0 to use the rule. The firm
 * values and rules of thumb below are illustrative demo values, not any firm's
 * standard, and nothing here claims code compliance or professional design
 * review.
 *
 * Every traced dimension and space use is recorded with `s.set`. `s.finish()`
 * checks each value against the model and stamps each element under
 * `architecture.starter_trace`, so `starters.read`,
 * `starters.unconfirmedValues`, the opt-in `starter-assumed-values` lint rule,
 * and the live rule trace schedule read it back and track later edits.
 *
 * Ids are stable (`<prefix>-…`), so running twice with the same inputs on an
 * empty model produces the same model. When run on an existing model such as
 * Showcase with origin left at (0, 0), the classroom places clear of existing
 * geometry.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- classroom-starter`.
 */
import { building, defineScript, starters, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
type Length = ReturnType<typeof ft>;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "space"] },
  parameters: {
    classroomWidth: { type: "quantity", kind: "length", unit: "ft", label: "Classroom width (0 uses the firm's rule)", min: 0, default: 0 },
    classroomDepth: { type: "quantity", kind: "length", unit: "ft", label: "Classroom depth (0 uses the firm's rule)", min: 0, default: 0 },
    ceilingHeight: { type: "quantity", kind: "length", unit: "ft", label: "Classroom ceiling height (0 uses the firm's rule)", min: 0, default: 0 },
    ageGroup: {
      type: "choice",
      label: "Classroom space use row",
      choices: [
        { value: "age_9_plus", label: "Classrooms (age 9 and over)" },
        { value: "ages_5_8", label: "Classrooms (ages 5 to 8)" },
      ],
      default: "age_9_plus",
    },
    includeAlcove: { type: "boolean", label: "Include coat/storage alcove beside the corridor", default: true },
    originX: { type: "quantity", kind: "length", unit: "ft", label: "Corner east (0 auto-clears existing geometry)", default: 0 },
    originY: { type: "quantity", kind: "length", unit: "ft", label: "Corner north (0 auto-clears existing geometry)", default: 0 },
    prefix: { type: "text", label: "Id prefix", maxLength: 40, default: "cr" },
    rooms: { type: "boolean", label: "Trace classroom (and alcove) rooms from walls with building.spaceUses", default: true },
  },
  run(ctx, p) {
    ctx.label(`Classroom starter: repeatable instruction bay${p.includeAlcove ? " with coat/storage alcove" : ""} and rule trace`);
    ctx.note({ publicNote: "Lay out a repeatable classroom bay from a sourced rule table using building.spaceUses citations and stamp every traced field." });

    const spaceUses = building.spaceUses(ctx);
    const classroomUseId = p.ageGroup === "ages_5_8" ? "classroom_5_8" : "classroom_9_plus";
    const classroomUse = spaceUses.find((u) => u.id === classroomUseId);
    const storageUse = spaceUses.find((u) => u.id === "storage");
    const classCite = classroomUse?.ventilationCite ?? "IMC 2021 Table 403.3.1.1 (not verified)";
    const storageCite = storageUse?.ventilationCite ?? "IMC 2021 Table 403.3.1.1 (not verified)";

    const rules = starters.rules([
      { id: "classroom.width", value: ft(30), source: "firm", label: "Classroom bay width" },
      { id: "classroom.depth", value: ft(30), source: "firm", label: "Classroom depth from corridor to exterior wall" },
      { id: "classroom.wall_height", value: ft(12), source: "firm", label: "Floor-to-deck wall height" },
      { id: "classroom.ceiling_height", value: ft(10), source: "firm", label: "Acoustic ceiling tile height" },
      { id: "corridor.wall_thickness", value: inch(6), source: "firm", label: "Corridor wall thickness" },
      { id: "exterior.wall_thickness", value: inch(10), source: "firm", label: "Exterior daylight wall thickness" },
      { id: "partition.thickness", value: inch(5), source: "rule_of_thumb", label: "Demising partition thickness" },
      { id: "slab.thickness", value: inch(6), source: "rule_of_thumb", label: "Floor slab thickness" },
      { id: "entry.door_width", value: ft(3), source: "firm", label: "Corridor entry door width" },
      { id: "entry.door_height", value: ft(7), source: "rule_of_thumb", label: "Corridor entry door height" },
      { id: "window.width", value: ft(5), source: "rule_of_thumb", label: "Exterior daylight window width" },
      { id: "window.height", value: ft(5), source: "rule_of_thumb", label: "Exterior daylight window height" },
      { id: "window.sill", value: ft(3), source: "rule_of_thumb", label: "Exterior daylight window sill height" },
      { id: "alcove.width", value: ft(8), source: "firm", label: "Coat/storage alcove width" },
      { id: "alcove.depth", value: ft(12), source: "firm", label: "Coat/storage alcove depth" },
      { id: "alcove.ceiling_height", value: ft(9), source: "rule_of_thumb", label: "Coat/storage alcove ceiling height" },
      { id: "alcove.door_width", value: ft(3), source: "rule_of_thumb", label: "Coat/storage alcove door width" },
      { id: "alcove.door_height", value: ft(7), source: "rule_of_thumb", label: "Coat/storage alcove door height" },
      { id: "classroom.use", value: classroomUseId, source: "code", cite: classCite, label: "Classroom space use from building.spaceUses" },
      { id: "alcove.use", value: "storage", source: "code", cite: storageCite, label: "Storage alcove space use from building.spaceUses" },
    ]);

    const givenLength = (m: Length) => (m.value > 0 ? m : undefined);
    const s = starters.begin(ctx, {
      starter: "classroom",
      rules,
      given: {
        "classroom.width": givenLength(p.classroomWidth),
        "classroom.depth": givenLength(p.classroomDepth),
        "classroom.ceiling_height": givenLength(p.ceilingHeight),
      },
    });

    const len = (key: string) => s.value(key) as Length;
    const mm = (key: string) => units.in_(len(key), "mm");
    const hasExisting = ctx.model.ofKind("wall").length > 0 || ctx.model.ofKind("space").length > 0;
    const autoClear = hasExisting && p.originX.value === 0 && p.originY.value === 0;
    const x0 = units.in_(autoClear ? ft(-1600) : p.originX, "mm");
    const y0 = units.in_(autoClear ? ft(-1400) : p.originY, "mm");
    const at = (x: number, y: number) => ({ x: units.mm(x0 + x), y: units.mm(y0 + y) });
    const id = (what: string) => `${p.prefix}-${what}`;
    const tag = p.prefix.toUpperCase();

    const W = mm("classroom.width");
    const D = mm("classroom.depth");
    const wAlc = mm("alcove.width");
    const dAlc = mm("alcove.depth");

    const minW = Math.max(3 * mm("window.width") + 2400, units.in_(ft(20), "mm"));
    if (W < minW) throw new Error(`Increase classroomWidth to at least ${minW.toFixed(0)} mm to fit the three exterior daylight windows.`);
    const minD = Math.max(p.includeAlcove ? dAlc + 1200 : 0, units.in_(ft(16), "mm"));
    if (D < minD) throw new Error(`Increase classroomDepth to at least ${minD.toFixed(0)} mm${p.includeAlcove ? " to accommodate the coat/storage alcove" : ""}.`);
    const minWallH = Math.max(
      mm("classroom.ceiling_height"),
      p.includeAlcove ? mm("alcove.ceiling_height") : 0,
      mm("entry.door_height"),
      mm("window.sill") + mm("window.height"),
    );
    if (mm("classroom.wall_height") < minWallH) {
      throw new Error(`classroom.wall_height (${mm("classroom.wall_height").toFixed(0)} mm) is lower than the ceiling or openings (${minWallH.toFixed(0)} mm). Lower ceilingHeight or raise the wall height rule.`);
    }

    const levels = ctx.model.levels();
    const level = (levels.find((l) => l.name === "Level 1") ?? levels[0])?.id ?? building.level(ctx, { id: id("level-1"), name: "Level 1", elevation: ft(0) });

    // Column/bay grids carrying the prefix so labels remain unique across models.
    building.grid(ctx, { level, from: at(0, -1800), to: at(0, D + 1800), label: `${tag}-1`, id: id("grid-1") });
    building.grid(ctx, { level, from: at(W, -1800), to: at(W, D + 1800), label: `${tag}-2`, id: id("grid-2") });
    if (p.includeAlcove) {
      building.grid(ctx, { level, from: at(W + wAlc, -1800), to: at(W + wAlc, D + 1800), label: `${tag}-3`, id: id("grid-3") });
    }
    building.grid(ctx, { level, from: at(-1800, 0), to: at(W + (p.includeAlcove ? wAlc : 0) + 1800, 0), label: `${tag}-A`, id: id("grid-A") });
    building.grid(ctx, { level, from: at(-1800, D), to: at(W + (p.includeAlcove ? wAlc : 0) + 1800, D), label: `${tag}-B`, id: id("grid-B") });

    // Floor slab covering the classroom (and alcove when included).
    const floorOutline = p.includeAlcove
      ? [at(0, 0), at(W + wAlc, 0), at(W + wAlc, dAlc), at(W, dAlc), at(W, D), at(0, D)]
      : [at(0, 0), at(W, 0), at(W, D), at(0, D)];
    const floorId = building.floor(ctx, {
      level,
      points: floorOutline,
      thickness: len("slab.thickness"),
      id: id("floor"),
    });
    s.set(floorId, "thickness", "slab.thickness");

    const wall = (what: string, from: [number, number], to: [number, number], lengthId: string, thicknessId: string) => {
      const wallId = building.wall(ctx, { level, from: at(...from), to: at(...to), height: len("classroom.wall_height"), thickness: len(thicknessId), id: id(what) });
      s.set(wallId, "length", lengthId);
      s.set(wallId, "height", "classroom.wall_height");
      s.set(wallId, "thickness", thicknessId);
      return wallId;
    };

    // Main instruction room walls: corridor south, exterior daylight north, west and east demising partitions.
    const corridorWall = wall("corridor-wall", [0, 0], [W, 0], "classroom.width", "corridor.wall_thickness");
    const exteriorWall = wall("exterior-wall", [W, D], [0, D], "classroom.width", "exterior.wall_thickness");
    wall("west-wall", [0, D], [0, 0], "classroom.depth", "partition.thickness");
    const eastWall = wall("east-wall", [W, 0], [W, D], "classroom.depth", "partition.thickness");

    // Corridor entry door near the west side of the corridor wall.
    const entryDoor = building.door(ctx, {
      wall: corridorWall,
      along: units.mm(Math.max(900, W * 0.15)),
      width: len("entry.door_width"),
      height: len("entry.door_height"),
      mark: `${tag}-D1`,
      id: id("entry-door"),
    });
    s.set(entryDoor, "width", "entry.door_width");
    s.set(entryDoor, "height", "entry.door_height");

    // Three evenly distributed exterior daylight windows along the north wall.
    const winW = mm("window.width");
    for (let i = 0; i < 3; i++) {
      const center = ((i + 1) * W) / 4;
      const winId = building.window(ctx, {
        wall: exteriorWall,
        along: units.mm(center - winW / 2),
        width: len("window.width"),
        height: len("window.height"),
        sill: len("window.sill"),
        mark: `${tag}-W${i + 1}`,
        id: id(`daylight-window-${i + 1}`),
      });
      s.set(winId, "width", "window.width");
      s.set(winId, "height", "window.height");
    }

    // Main instruction room ACT ceiling (2x4 tile grid).
    const mainCeiling = building.ceiling(ctx, {
      level,
      outline: [at(0, 0), at(W, 0), at(W, D), at(0, D)],
      height: len("classroom.ceiling_height"),
      grid: { preset: "2x4" },
      id: id("ceiling"),
    });
    s.set(mainCeiling, "height", "classroom.ceiling_height");

    // Optional coat/storage alcove on the east corridor side.
    if (p.includeAlcove) {
      wall("alcove-corridor-wall", [W, 0], [W + wAlc, 0], "alcove.width", "corridor.wall_thickness");
      wall("alcove-east-wall", [W + wAlc, 0], [W + wAlc, dAlc], "alcove.depth", "partition.thickness");
      wall("alcove-north-wall", [W + wAlc, dAlc], [W, dAlc], "alcove.width", "partition.thickness");
      const alcoveDoor = building.door(ctx, {
        wall: eastWall,
        along: units.mm(dAlc / 2 - mm("alcove.door_width") / 2),
        width: len("alcove.door_width"),
        height: len("alcove.door_height"),
        mark: `${tag}-D2`,
        id: id("alcove-door"),
      });
      s.set(alcoveDoor, "width", "alcove.door_width");
      s.set(alcoveDoor, "height", "alcove.door_height");

      const alcoveCeiling = building.ceiling(ctx, {
        level,
        outline: [at(W, 0), at(W + wAlc, 0), at(W + wAlc, dAlc), at(W, dAlc)],
        height: len("alcove.ceiling_height"),
        id: id("alcove-ceiling"),
      });
      s.set(alcoveCeiling, "height", "alcove.ceiling_height");
    }

    // Rooms traced from walls with cited space uses from building.spaceUses.
    if (p.rooms) {
      const classroomRoom = building.spaceInWalls(ctx, {
        level,
        inside: at(W / 2, D / 2),
        number: `${tag}-101`,
        name: p.ageGroup === "ages_5_8" ? "Classroom (Ages 5-8)" : "Classroom (Age 9+)",
        use: s.value("classroom.use") as string,
        id: id("classroom"),
      });
      s.set(classroomRoom, "use", "classroom.use");

      if (p.includeAlcove) {
        const alcoveRoom = building.spaceInWalls(ctx, {
          level,
          inside: at(W + wAlc / 2, dAlc / 2),
          number: `${tag}-102`,
          name: "Coat / Storage Alcove",
          use: s.value("alcove.use") as string,
          id: id("alcove"),
        });
        s.set(alcoveRoom, "use", "alcove.use");
      }
    }

    const done = s.finish();
    const unconfirmed = done.trace.filter((t) => t.source === "rule_of_thumb");
    ctx.report("Rules", done.rules.map((r) => ({ rule: r.id, from: r.source, ...(r.cite ? { cite: r.cite } : {}), value: r.text, set: r.set, ...(r.overridden ? { overridden: true } : {}) })));
    ctx.report("Rule trace", done.trace.map((t) => ({ element: t.elementId, field: t.field, value: t.text, from: t.from, source: t.source, basis: t.basis.maturity })));
    ctx.report("Space uses", {
      classroom: classroomUse
        ? {
            id: classroomUse.id,
            name: classroomUse.name,
            occupantsPer1000Ft2: classroomUse.occupantsPer1000Ft2 ?? null,
            outdoorAirCfmPerPerson: classroomUse.outdoorAirCfmPerPerson ?? null,
            outdoorAirCfmPerFt2: classroomUse.outdoorAirCfmPerFt2 ?? null,
            cite: classroomUse.ventilationCite ?? null,
          }
        : null,
      alcove: p.includeAlcove && storageUse
        ? { id: storageUse.id, name: storageUse.name, outdoorAirCfmPerFt2: storageUse.outdoorAirCfmPerFt2 ?? null, cite: storageUse.ventilationCite ?? null }
        : null,
    });
    ctx.report("Unconfirmed rule-of-thumb count", {
      count: unconfirmed.length,
      note: "Run starters.unconfirmedValues(ctx) with reads: { all: true } before issue to audit every remaining assumed or rule_of_thumb value.",
    });
  },
});
