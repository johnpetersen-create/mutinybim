/**
 * What goes through a fire-rated wall and floor, before and after a firestop note is typed for one of them.
 *
 * The report finds the pipes and ducts. It never says a firestop is right: you type the note, such as the tested
 * system's number from your submittal, and it lists the crossings that still have none. Then it compares the pipe
 * with limits typed for that note, and again after the wall is raised to 3 hours. The limits here are made up.
 *
 * Run it: `npm run example -- rated-crossings`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const { mm, ft } = units;
const NOTE = "fire.firestop_note";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "A-1148", maxLength: 20 },
    note: { type: "text", label: "Firestop note for the pipe, from your submittal", default: "Sample note: replace with your tested system", maxLength: 120 },
  },
  run(ctx, params) {
    ctx.note({ publicNote: "Run a pipe and a duct through a sample rated wall and list which has a firestop note." });
    const level = building.level(ctx, { name: "Rated crossing sample level", elevation: ft(560) });
    ctx.edit({ type: "create_element_type", typeId: "crossing-wall-2h", name: "Sample 2-hour wall", forKinds: ["wall"], values: { "arch.fire_resistance": 2 } });
    const wall = building.wall(ctx, { id: "rc-wall", level, from: { x: mm(0), y: mm(0) }, to: { x: mm(6000), y: mm(0) }, height: mm(3000), typeId: "crossing-wall-2h", label: "W-2HR" });
    const bore = building.wallOpening(ctx, { wall, along: mm(1500), diameter: mm(100), sill: mm(1950), mark: "SL-1" });
    ctx.edit({
      type: "route_run", idPrefix: "rc-water", levelId: level, domain: "pipe", size: { shape: "pipe", nominalMm: 50.8, material: "copper" }, elevationMm: 2000,
      system: { id: "rc-cw", kind: "domestic_cold_water", name: "Sample cold water" }, points: [{ x: 1500, y: -1000 }, { x: 1500, y: 1000 }],
    });
    // No hole is modeled for the duct.
    ctx.edit({
      type: "route_run", idPrefix: "rc-air", levelId: level, domain: "duct", size: { shape: "rect", width: 400, height: 200 }, elevationMm: 2400,
      system: { id: "rc-sa", kind: "supply_air", name: "Sample supply air" }, points: [{ x: 4000, y: -1000 }, { x: 4000, y: 1000 }],
    });
    const tell = (title: string) => {
      const read = building.ratedCrossings(ctx, { hostIds: [wall], evidenceKey: NOTE });
      ctx.report(title, read.hosts.flatMap((h) => h.crossings.map((c) => ({ wall: h.name, hours: h.hours, run: c.domain, size: c.size, hole: c.opening?.id ?? null, space: c.opening && c.opening.spaceMm !== null ? Math.round(c.opening.spaceMm) : null, status: c.status }))));
    };
    tell("Before");
    ctx.edit({ type: "set_element_values", elementIds: [bore], values: { [NOTE]: params.note } });
    tell("After the pipe's note is typed");
    const listings = [{ id: params.note, source: "Made up for this example", hours: 2, hosts: ["wall" as const], runs: ["pipe" as const], materials: ["copper"], maxSize: mm(110), insulated: "no" as const, minSpace: mm(10) }];
    const compare = (title: string) => {
      const read = building.ratedCrossings(ctx, { hostIds: [wall], evidenceKey: NOTE, listings });
      ctx.report(title, read.hosts.flatMap((h) => h.crossings.map((c) => ({ hours: h.hours, run: c.domain, match: c.listing?.match ?? "no note", outside: c.listing?.outside ?? [] }))));
    };
    compare("Against the limits typed");
    ctx.edit({ type: "set_element_values", elementIds: [wall], values: { "arch.fire_resistance": 3 } });
    compare("With the wall raised to 3 hours");

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "RATED CROSSINGS", discipline: "architecture" });
    documents.placeCalcBlock(ctx, sheet, "architecture.rated_crossings", { x: mm(20), y: mm(20) }, { title: "SAMPLE CROSSINGS", options: { hostIds: wall, evidenceKey: NOTE } });
  },
});
