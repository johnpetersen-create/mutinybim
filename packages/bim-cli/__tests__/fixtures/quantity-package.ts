import { building, defineScript, documents, units } from "@permitzip/bim-script";

const mm = units.mm;
const point = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Quantity package: plan and scoped wall takeoff");
    building.setUnitSystem(ctx, "metric");
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const upper = building.level(ctx, { name: "Upper", elevation: mm(4100) });
    const included = building.walls(ctx, { level, points: [point(0, 0), point(5432, 0)], thickness: mm(200), height: mm(3000) });
    building.door(ctx, { wall: included.element(1), along: mm(2200), width: mm(900), height: mm(2100) });
    building.walls(ctx, { level: upper, points: [point(0, 0), point(10000, 0)], thickness: mm(200), height: mm(3000) });
    const sheet = documents.sheet(ctx, { id: "qto-sheet", number: "Q-101", name: "Wall estimating handoff" });
    const plan = documents.planView(ctx, { name: "Level 1 plan", level, scale: 50 });
    documents.place(ctx, sheet, plan, point(240, 230));
    const schedule = documents.schedule(ctx, {
      id: "lower-wall-quantities", name: "Level 1 wall quantities", classes: ["arch.wall"],
      levels: ["Level 1"], totals: true,
      columns: [
        "qto.group",
        { id: "length", kind: "field", path: "qto.length", heading: "CENTRELINE {unit}", total: true, unit: "m", precision: { kind: "decimals", digits: 3 } },
        { id: "area", kind: "field", path: "qto.area_net", heading: "NET FACE {unit}", total: true, unit: "m2", precision: { kind: "decimals", digits: 3 } },
      ],
    });
    documents.place(ctx, sheet, schedule, point(550, 265));

    const upperSheet = documents.sheet(ctx, { id: "qto-upper", number: "Q-102", name: "Upper wall estimating handoff" });
    const upperSchedule = documents.schedule(ctx, {
      id: "upper-wall-quantities", name: "Upper wall quantities", classes: ["arch.wall"],
      levels: ["Upper"], totals: true,
      columns: [
        "qto.group",
        { id: "length", kind: "field", path: "qto.length", heading: "UPPER CENTRELINE {unit}", total: true, unit: "m", precision: { kind: "decimals", digits: 3 } },
      ],
    });
    documents.place(ctx, upperSheet, upperSchedule, point(550, 265));
    documents.sheet(ctx, { id: "other-sheet", number: "Q-103", name: "Unselected coordination sheet" });

    // A reference measurement is not a native takeoff line.
    const underlayId = ctx.id("reference");
    const sourceDigest = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    ctx.edit({
      type: "place_underlay", underlayId, levelId: upper, opacityPct: 0,
      source: { format: "pdf", provider: "example.synthetic", ref: "reference-quantity", name: "Unrelated reference", page: 1, sourceDigest },
    });
    ctx.edit({
      type: "calibrate_underlay", underlayId, expectedDigest: sourceDigest,
      calibration: { method: "two_points", a: { x: 20, y: 20 }, b: { x: 120, y: 20 }, distanceMm: 5000 },
    });
    documents.recordReferenceMeasurement(ctx, {
      underlayId, expectedDigest: sourceDigest, expectedMmPerUnit: 50, pageSize: { x: 250, y: 150 },
      kind: "length", label: "Reference-only wall length", points: [{ x: 20, y: 20 }, { x: 120, y: 20 }],
    });
  },
});
