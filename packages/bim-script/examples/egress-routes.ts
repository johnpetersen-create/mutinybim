/**
 * Two ways out of an upstairs office, down one stair to two doors, before and after a cabinet is moved out of the way.
 *
 * You name the stops in order. The report walks each stretch and measures it, or says what is in the way. The widths
 * and lengths are yours to give: it knows no code limit.
 *
 * Run it: `npm run example -- egress-routes`.
 */
import { building, defineScript, documents, units, type EgressRoutesSpec } from "@permitzip/bim-script";

const { mm, ft } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const shell = [at(0, 0), at(12_000, 0), at(12_000, 6000), at(0, 6000)];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "A-1151", maxLength: 20 },
    width: { type: "number", label: "Clear width of a route, mm", default: 915 },
    doorWidth: { type: "number", label: "Clear width in a doorway, mm", default: 813 },
    longest: { type: "number", label: "Longest route allowed, m, from your code analysis", default: 40 },
  },
  run(ctx, params) {
    ctx.note({ publicNote: "Model a small two-story sample and walk two named ways out of its upstairs office." });
    const ground = building.level(ctx, { name: "Egress sample ground", elevation: ft(600) });
    const upper = building.level(ctx, { name: "Egress sample upper", elevation: mm(182_880 + 3000) });
    const walls = building.walls(ctx, { id: "eg-g", level: ground, points: shell, closed: true, height: mm(2800) });
    building.walls(ctx, { id: "eg-u", level: upper, points: shell, closed: true, height: mm(2800) });
    building.floor(ctx, { id: "eg-floor", level: upper, points: shell, holes: [[at(5240, 500), at(10_000, 500), at(10_000, 1500), at(5240, 1500)]], thickness: mm(200) });
    const inner = building.wall(ctx, { id: "eg-inner", level: upper, from: at(4000, 0), to: at(4000, 6000), height: mm(2800) });
    building.door(ctx, { id: "eg-door-office", wall: inner, along: mm(2550), width: mm(900), height: mm(2100), mark: "EG-1" });
    building.door(ctx, { id: "eg-door-east", wall: walls.element(2), along: mm(2550), width: mm(900), height: mm(2100), mark: "EG-2" });
    building.door(ctx, { id: "eg-door-south", wall: walls.element(1), along: mm(11_000), width: mm(900), height: mm(2100), mark: "EG-3" });
    const stair = building.stair(ctx, { id: "eg-stair", level: ground, topLevel: upper, from: at(10_000, 1000), to: at(5240, 1000), risers: 18, width: mm(1000) });
    const office = building.spaceInWalls(ctx, { id: "eg-office", level: upper, inside: at(2000, 3000), number: "E201", name: "SAMPLE OFFICE" });

    const cabinet = "eg-cabinet";
    ctx.edit({ type: "create_element", kind: "component", elementId: cabinet, levelId: upper, label: "File cabinets", category: "equipment", placement: { kind: "point", position: { x: 8000, y: 1850 } }, size: { widthMm: 7800, depthMm: 300, heightMm: 1200 } });
    const spec: EgressRoutesSpec = {
      routes: [{ name: "East", stops: [office, "EG-1", stair, "EG-2"] }, { name: "South", stops: [office, "EG-1", stair, "EG-3"] }],
      width: mm(params.width), doorWidth: mm(params.doorWidth), longest: units.m(params.longest),
    };
    const tell = (title: string) => {
      const read = building.egressRoutes(ctx, spec);
      ctx.report(title, {
        routes: read.routes.map((r) => ({ name: r.name, status: r.status, meters: r.lengthMm === null ? null : Math.round(r.lengthMm / 10) / 100, inTheWay: r.legs.flatMap((l) => l.blockedBy), overLongest: r.overLongest })),
        together: read.shared.map((s) => ({ until: s.until, meters: Math.round(s.lengthMm / 10) / 100 })), unread: read.unreadIds.length,
      });
    };
    tell("With cabinets across the way");
    ctx.edit({ type: "delete_elements", ids: [cabinet], policy: "refuse" });
    tell("With the cabinets gone");

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "EGRESS ROUTES", discipline: "architecture" });
    documents.placeCalcBlock(ctx, sheet, "architecture.egress_routes", { x: mm(20), y: mm(20) }, {
      title: "SAMPLE WAYS OUT",
      options: { routes: `East: ${office} > EG-1 > ${stair} > EG-2; South: ${office} > EG-1 > ${stair} > EG-3`, widthMm: params.width, doorWidthMm: params.doorWidth, longestMm: params.longest * 1000 },
    });
  },
});
