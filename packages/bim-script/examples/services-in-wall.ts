/**
 * Before cutting a wall: what is inside it. An 8 in. wall with a cold water
 * pipe and tee through it, a 3/4 in. conduit and a receptacle on panel circuit LP-1-3 in
 * it, and a supply duct running 3 in. off its north face. The script plans a
 * 12 in. square opening where a new duct should pass and lists what that
 * opening would cut, then reads the whole wall from its north face.
 *
 * checks.servicesIn reads the model only. It names the circuit an item is on
 * but never says the circuit is off: confirm that on site.
 *
 * Run locally with `npm run example -- services-in-wall`.
 */
import { building, checks, defineScript, equipment, routes, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Plan a duct opening in a wall and list the services it would cut." });
    const p = (x: number, y: number) => ({ x: ft(640 + x), y: ft(y) });
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level, from: p(0, 0), to: p(20, 0), thickness: inch(8), height: ft(10) });

    const main = routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: ft(4), insulation: null,
      system: { id: "services-in-dcw", kind: "domestic_cold_water", name: "Domestic cold water" },
      points: [p(5, -3), p(5, 3)],
    });
    // The wall contains the tee's body even though its branch port sits on the main's axis.
    routes.branch(ctx, {
      level, domain: "pipe", trunk: main.segment(1), size: routes.pipe(inch(0.5), "copper"), insulation: null,
      system: { id: "services-in-dcw", kind: "domestic_cold_water" },
      points: [p(5, 0), p(2, 0)],
    });
    const conduit = routes.along(ctx, {
      level, domain: "conduit", size: routes.conduit(inch(0.75), "emt"), height: ft(4.5),
      system: { id: "services-in-power", kind: "power", name: "Receptacle branch" },
      points: [p(6, 0), p(16, 0)],
    }).segment(1);
    routes.along(ctx, {
      level, domain: "duct", size: routes.round(inch(6)), height: ft(7),
      system: { id: "services-in-sa", kind: "supply_air", name: "Supply air" },
      points: [p(2, 10 / 12), p(18, 10 / 12)],
    });
    const panel = equipment.place(ctx, { level, type: "builtin:panelboard-225@1", mark: "LP-1", at: p(30, 10) });
    const outlet = equipment.place(ctx, { level, type: "builtin:gfci-receptacle@1", mark: "GFCI-1", at: p(16, 0), height: ft(4) });
    const circuit = ctx.id("lp-1-3");
    ctx.edit({ type: "create_service_link", linkId: circuit, sourceId: panel.id, positions: [3], electrical: { ratingA: 20 }, description: "Receptacles", members: [{ elementId: outlet.id }] });
    // The conduit carries that circuit.
    routes.assignServiceRuns(ctx, circuit, [conduit]);

    // The planned opening: 12 in. square, centred 6 ft along and 4 ft 6 in. up.
    const opening = building.wallOpening(ctx, { wall, along: ft(6), sill: ft(4), width: inch(12), height: inch(12), mark: "NEW-DUCT" });
    const cut = checks.servicesIn(ctx, { opening, margin: inch(0) });
    const wholeWall = checks.servicesIn(ctx, { wall, face: "left", margin: inch(4) });

    const row = (i: (typeof cut.items)[number]) => ({
      id: i.id, kind: i.kind, carries: i.carries ?? i.name, size: i.size,
      // A length's value is in metres.
      depthFromFaceIn: i.depthFromFace ? Math.round((i.depthFromFace.value / 0.0254) * 10) / 10 : null,
      circuits: i.circuits.map((c) => c.circuit),
    });
    ctx.report("This opening would cut", cut.items.map(row));
    ctx.report("Inside the wall, or within 4 in. of it, from the north face", wholeWall.items.map(row));
    ctx.report("Note", cut.note);
    ctx.label(`Plan a wall opening: it would cut ${cut.items.length} service item(s)`);
  },
});
