// SPDX-License-Identifier: Apache-2.0
/**
 * Find the mistakes: a walk game made from what the model's own checks find.
 *
 * A stand goes by each finding a walking person can see and get to, and by a
 * few things no finding names. Look around, and call the stands that are by
 * something wrong. A right call scores and says what is wrong. A wrong one
 * costs points.
 *
 * Give it a level of your own to play there. With none, it builds a small
 * plant room with mistakes in it, beside whatever is there. Run it again after the design has changed:
 * what was fixed drops out, new findings come in, and the rest keep their
 * numbers. `find-the-mistakes-questions` turns the numbers people called into
 * questions on the drawings.
 *
 * Add what you saw yourself, that no check looks for: `own` takes what it is
 * about, where it is seen from and one sentence saying what is wrong. The
 * sample has two: a unit too near the roof's edge, and a pump in front of a
 * window.
 *
 * Make it yours: `types`, `disciplines` or `pick` choose the findings, `say`
 * the words, and `stand` another part to call them with.
 *
 * Run it: `npm run example -- find-the-mistakes`.
 */
import { building, defineScript, equipment, games, parts, routes, units, type ScriptContext } from "@permitzip/bim-script";

const mm = units.mm;

/** East of all that is there, so the sample never lands inside a building. */
function clearGround(ctx: ScriptContext): number {
  const xs = [
    ...ctx.model.ofKind("wall").flatMap((w) => [w.start.x, w.end.x]),
    ...ctx.model.ofKind("slab").flatMap((s) => s.outline.map((p) => p.x)),
    ...ctx.model.ofKind("part").map((p) => p.position.x),
  ];
  return xs.length > 0 ? Math.ceil((xs.reduce((a, b) => Math.max(a, b)) + 10_000) / 1000) * 1000 : 0;
}

/** A plant room on a roof that nobody has coordinated yet. */
function sampleRoom(ctx: ScriptContext): string {
  const east = clearGround(ctx);
  const at = (x: number, y: number) => ({ x: mm(east + x), y: mm(y) });
  const level = building.level(ctx, { id: "find-level", name: "Sample plant room", elevation: mm(6000) });
  building.floor(ctx, { level, points: [at(-150, -5000), at(12150, -5000), at(12150, 9150), at(-150, 9150)], thickness: mm(200) });
  const wall = (id: string, from: { x: number; y: number }, to: { x: number; y: number }) => building.wall(ctx, { id, level, from: at(from.x, from.y), to: at(to.x, to.y), thickness: mm(200), height: mm(3600) });
  const south = wall("find-south", { x: 0, y: 0 }, { x: 12000, y: 0 });
  wall("find-east", { x: 12000, y: 0 }, { x: 12000, y: 9000 });
  const north = wall("find-north", { x: 12000, y: 9000 }, { x: 0, y: 9000 });
  wall("find-west", { x: 0, y: 9000 }, { x: 0, y: 0 });
  building.window(ctx, { wall: north, along: mm(6500), width: mm(1800), height: mm(1500), sill: mm(600), mark: "W1" });
  building.door(ctx, { wall: south, along: mm(3000), width: mm(914), height: mm(2134), mark: "D1", swing: "inward" });

  const box = (type: string, family: string, category: "generic" | "electrical_equipment" | "mechanical_equipment", size: readonly [number, number, number], front = 0) => {
    const b = parts.part(family, { type: "Sample", category });
    b.box({ length: mm(size[0]), width: mm(size[1]), height: mm(size[2]) });
    if (front) b.clearance({ id: "front", name: "Working space", purpose: "service_access", face: "front", depth: mm(front) });
    ctx.edit({ type: "save_part_types", types: [{ typeId: `example.${type}`, definition: b.build() }] });
    return (mark: string, x: number, y: number, rotationDeg = 0) => equipment.place(ctx, { id: `find-${mark.toLowerCase()}`, type: `example.${type}`, level, mark, at: at(x, y), rotationDeg });
  };
  // A crate in the space somebody needs to work on the panel.
  box("find-panel", "Panelboard", "electrical_equipment", [200, 600, 1800], 1000)("PNL-1", 11000, 8790, 270);
  const crate = box("find-crate", "Crate", "generic", [700, 600, 900]);
  crate("CR-1", 11000, 8000);
  crate("CR-2", 700, 6000);
  const pump = box("find-pump", "Pump", "mechanical_equipment", [900, 600, 800]);
  pump("P-1", 5500, 8400);
  pump("P-2", 7500, 8400);
  // Outside, 2 ft from the edge of the roof.
  box("find-rtu", "Rooftop unit", "mechanical_equipment", [1800, 1000, 1200])("RTU-1", 9000, -3890);

  const system = (id: string, kind: "domestic_cold_water" | "supply_air" | "sanitary", name: string) => ({ id: `find-${id}`, kind, name });
  routes.along(ctx, { id: "find-duct", level, domain: "duct", size: routes.rect(mm(500), mm(300)), system: system("sa", "supply_air", "Supply air"), height: mm(2700), points: [at(300, 3500), at(11700, 3500)] });
  // Straight through the duct.
  routes.along(ctx, { id: "find-water", level, domain: "pipe", size: routes.pipe(units.in(3), "copper"), system: system("cw", "domestic_cold_water", "Cold water"), height: mm(2700), points: [at(8000, 1000), at(8000, 7000)] });
  // Down in front of the door.
  routes.along(ctx, { id: "find-drain", level, domain: "pipe", size: routes.pipe(units.in(3), "pvc"), system: system("ss", "sanitary", "Drain"), height: mm(300), points: [{ ...at(3480, 700), height: mm(300) }, { ...at(3480, 700), height: mm(2400) }] });
  return level;
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Put call stands by findings from the model's own checks and by a few things no finding names, and saved a walk game that scores the calls." },
  reads: { all: true },
  parameters: {
    level: { type: "text", label: "Level to play on, by id or name (none: a sample room)", maxLength: 200, default: "" },
    name: { type: "text", label: "Name of the game", maxLength: 80, default: "Find the mistakes" },
    finds: { type: "number", label: "Mistakes to find", default: 8, min: 1, max: 20 },
    decoys: { type: "number", label: "Stands by things no finding names", default: 4, min: 0, max: 10 },
    about: { type: "text", label: "A mistake you saw yourself: the id or mark of the thing (none: skip)", maxLength: 200, default: "" },
    why: { type: "text", label: "What is wrong with it, in one sentence", maxLength: 160, default: "" },
    discipline: { type: "text", label: "Only one discipline's findings (none: every one)", maxLength: 80, default: "" },
  },
  run(ctx, values) {
    const level = values.level.trim() || (ctx.model.find("find-level") ? "find-level" : sampleRoom(ctx));
    const sample = level !== "find-level" ? [] : [
      { about: "RTU-1", why: "This unit is close to the roof's edge. It needs a guard or fall protection within 10 ft of it." },
      { about: "P-1", why: "This pump stands right in front of the window, and shows from the street." },
    ].filter(({ about }) => ctx.model.find(`find-${about.toLowerCase()}`));
    const own = values.about.trim() && values.why.trim() ? [{ about: values.about, why: values.why }] : sample;
    const game = games.fromFindings(ctx, {
      name: values.name, level, finds: Math.round(values.finds), decoys: Math.round(values.decoys), own,
      ...(values.discipline.trim() ? { disciplines: [values.discipline.trim().toLowerCase()] } : {}),
    });
    ctx.report("Finds", game.finds.map((f) => ({ number: f.number, rule: f.finding?.rule ?? "own", says: f.says })));
    ctx.report("Stands by things no finding names", game.decoys.map((d) => d.number));
    if (game.ownLeftOut.length > 0) ctx.report("Your own that got no stand", game.ownLeftOut);
    ctx.report("Fixed since last time", game.gone);
    ctx.report("Findings that fit, and those left out", { findings: game.findings, ...game.leftOut });
    if (game.view && game.finds.length > 0) {
      const play = games.simulate(ctx, game.view, { maxSeconds: 300, people: { finder: game.finds.map((f) => ({ kind: "use" as const, part: `find-${f.number}`, interaction: "call", state: "Called" })) } });
      ctx.report("Every right call", { ended: play.phase, score: play.score });
    }
    ctx.label(game.finds.length > 0 ? `${values.name}: ${game.finds.length} to find. Open the view, press W and pick a role` : `${values.name}: nothing a walking person could see is wrong`);
  },
});
