/**
 * Before coring a floor: what is in it, and in the ceiling space under it. An
 * 8 in. Level 2 floor slab, a capped 1 in. cold water riser standing in a 4 in. sleeve
 * hole through it, a 6 in. supply duct hung 3 in. under it, and a light on panel
 * circuit LP-1-5 in the Level 1 ceiling below.
 *
 * The script plans a 6 in. core where a new drain should drop and lists what
 * that core would cut through the slab and the 6 in. under it, what stands in
 * the riser's opening, what is in the floor round the core, and what is over
 * the ceiling under it, up from its underside to the floor's underside.
 *
 * checks.servicesIn reads the model only. It names the circuit an item is on
 * but never says the circuit is off: confirm that on site.
 *
 * Run locally with `npm run example -- services-in-floor`.
 */
import { building, checks, defineScript, equipment, routes, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Plan a core through a floor and list the services it, the floor and the ceiling under it hold." });
    const p = (x: number, y: number) => ({ x: ft(640 + x), y: ft(40 + y) });
    // The model's own Level 1 and Level 2 when it has them (the Showcase's are 12 ft apart), else two 10 ft apart.
    const named = (name: string) => ctx.model.levels().find((l) => l.kind === "level" && l.name === name);
    const l1 = named("Level 1")?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const l2 = named("Level 2")?.id ?? building.level(ctx, { name: "Level 2", elevation: ft(10) });
    const storeyMm = (named("Level 2")?.elevationMm ?? 3048) - (named("Level 1")?.elevationMm ?? 0);
    // Heights above Level 1, as so many inches under the Level 2 floor's top.
    const under = (inches: number) => units.mm(storeyMm - inches * 25.4);
    const floor = building.floor(ctx, { level: l2, points: [p(0, 0), p(20, 0), p(20, 16), p(0, 16)], thickness: inch(8) });
    building.floorOpening(ctx, { floor, center: p(4, 4), diameter: inch(4) });

    routes.along(ctx, {
      level: l1, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: under(24), insulation: null,
      system: { id: "services-in-floor-dcw", kind: "domestic_cold_water", name: "Domestic cold water" }, capEnd: true,
      points: [p(4, 4), { ...p(4, 4), height: units.mm(storeyMm + 4 * 304.8) }],
    });
    // Its centreline 14 in. under the floor's top: 8 in. of slab, 3 in. clear, 3 in. to its centre.
    routes.along(ctx, {
      level: l1, domain: "duct", size: routes.round(inch(6)), height: under(14), insulation: null,
      system: { id: "services-in-floor-sa", kind: "supply_air", name: "Supply air" },
      points: [p(2, 10), p(18, 10)],
    });
    const ceiling = building.ceiling(ctx, { level: l1, outline: [p(0, 0), p(20, 0), p(20, 16), p(0, 16)], height: under(24) });
    const panel = equipment.place(ctx, { level: l1, type: "builtin:panelboard-225-480@3", mark: "LP-1", at: p(30, 10), values: { panel_name: "LP-1" } });
    const light = equipment.place(ctx, { level: l1, type: "builtin:downlight-6-led@1", mark: "DL-1", at: p(10, 11), height: under(24) });
    ctx.edit({ type: "create_service_link", linkId: ctx.id("lp-1-5"), sourceId: panel.id, positions: [5], electrical: { ratingA: 20 }, description: "Lighting", members: [{ elementId: light.id }] });

    // The planned core: 6 in. round, where a new drain drops from Level 2.
    building.floorOpening(ctx, { floor, center: p(10, 10.25), diameter: inch(6) });
    // Through the slab and 6 in. under it, where the bit breaks out.
    const core = checks.servicesIn(ctx, { floor, openingAt: p(10, 10.25), behind: inch(6), margin: inch(0) });
    const riser = checks.servicesIn(ctx, { floor, openingAt: p(4, 4) });
    // The riser stops 4 ft above Level 2. Probe just past its end, where only the cap reaches.
    const topMm = (named("Level 2")?.elevationMm ?? storeyMm) + 4 * 304.8;
    const cap = checks.servicesIn(ctx, { box: {
      min: { ...p(3.99, 3.99), z: units.mm(topMm + 2) },
      max: { ...p(4.01, 4.01), z: units.mm(topMm + 4) },
    }, margin: inch(0) });
    const round = { from: p(8, 8.5), to: p(12, 12.5) };
    const inFloor = checks.servicesIn(ctx, { floor, face: "top", region: round, behind: inch(6) });
    const overCeiling = checks.servicesIn(ctx, { ceiling, region: round });

    const row = (i: (typeof core.items)[number]) => ({
      id: i.id, kind: i.kind, carries: i.carries ?? i.name, size: i.size,
      // A length's value is in metres.
      depthFromFaceIn: i.depthFromFace ? Math.round((i.depthFromFace.value / 0.0254) * 10) / 10 : null,
      circuits: i.circuits.map((c) => c.circuit),
    });
    ctx.report("This core would cut", core.items.map(row));
    ctx.report("In the riser's opening", riser.items.map(row));
    ctx.report("Just above the riser end", cap.items.map(row));
    ctx.report("In the floor round the core, or 6 in. under it, from the top", inFloor.items.map(row));
    ctx.report("Over the ceiling under the core, from its underside", overCeiling.items.map(row));
    ctx.report("Note", core.note);
    ctx.label(`Plan a core through a floor: it would cut ${core.items.length} service item(s)`);
  },
});
