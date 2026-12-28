/**
 * Read the fixture legend on a synthetic 1:50 staff-room plan. Place
 * five plumbing fixtures, connect their waste ports to a demonstration
 * branch and count the six lockers separately. These symbols describe
 * this drawing convention only. Check the notes against the source sheet.
 */
import { defineScript, building, documents, equipment, routes, plumbing, units } from "@permitzip/bim-script";

/** Model millimetres per PDF point at 1:50. */
const MM_PER_PT = (25.4 / 72) * 50;
/** A plan point in millimetres, as a PDF point on the sheet (the plan's corner 100 pt in from the sheet's). */
const pt = (xMm: number, yMm: number) => ({ x: 100 + xMm / MM_PER_PT, y: 100 + yMm / MM_PER_PT });
const line = (layer: string, a: readonly [number, number], b: readonly [number, number]) => {
  const p = pt(a[0], a[1]);
  const q = pt(b[0], b[1]);
  return { x1: p.x, y1: p.y, x2: q.x, y2: q.y, layer };
};
const box = (layer: string, x: number, y: number, w: number, h: number) => [
  line(layer, [x, y], [x + w, y]),
  line(layer, [x + w, y], [x + w, y + h]),
  line(layer, [x + w, y + h], [x, y + h]),
  line(layer, [x, y + h], [x, y]),
];
/** A circle the way a PDF reader hands it over: sixteen short connected lines. */
const circle = (layer: string, cx: number, cy: number, r: number) =>
  Array.from({ length: 16 }, (_, i) => {
    const a = (i * Math.PI) / 8;
    const b = ((i + 1) * Math.PI) / 8;
    return line(layer, [cx + r * Math.cos(a), cy + r * Math.sin(a)], [cx + r * Math.cos(b), cy + r * Math.sin(b)]);
  });

const FIXT = "A-FIXT";

export default defineScript({
  kind: "route",
  parameters: {},
  reads: { levels: true, kinds: ["drawing_underlay", "part_type"] },
  run(ctx) {
    const level = building.level(ctx, { name: "Symbol exercise", elevation: units.mm(30000) });
    const sheet = documents.linkCad(ctx, {
      name: "A-102 Staff Room.pdf",
      format: "pdf",
      page: 1,
      host: { kind: "level", level },
      paperScale: "1:50",
      vectors: {
        layers: [{ name: "A-WALL" }, { name: FIXT }],
        segments: [
          ...box("A-WALL", 0, 0, 10000, 4000), // the room
          // Double-bowl kitchen sink: the counter outline, two bowls, a drain in each.
          ...box(FIXT, 1000, 200, 1200, 600),
          ...box(FIXT, 1060, 300, 500, 400),
          ...box(FIXT, 1640, 300, 500, 400),
          ...circle(FIXT, 1310, 500, 30),
          ...circle(FIXT, 1890, 500, 30),
          // Basin with a centred drain, then a WC with a tank and offset bowl.
          ...box(FIXT, 2900, 275, 600, 450),
          ...circle(FIXT, 3200, 500, 160), ...circle(FIXT, 3200, 500, 30),
          ...box(FIXT, 4450, 275, 700, 450),
          line(FIXT, [4630, 275], [4630, 725]),
          ...circle(FIXT, 4900, 500, 160), ...circle(FIXT, 4900, 500, 35),
          // A shower tray and a floor grate share the crossed outline.
          ...[ [6400, 450], [8000, 75] ].flatMap(([x = 0, r = 0]) => [
            ...box(FIXT, x - r, 500 - r, 2 * r, 2 * r),
            line(FIXT, [x - r, 500 - r], [x + r, 500 + r]),
            line(FIXT, [x + r, 500 - r], [x - r, 500 + r]),
            ...circle(FIXT, x, 500, 30),
          ]),
          // Six lockers, 300 mm wide and 450 mm deep, drawn as one outline split by five lines.
          ...box(FIXT, 3000, 3400, 1800, 450),
          ...[1, 2, 3, 4, 5].map((n) => line(FIXT, [3000 + 300 * n, 3400], [3000 + 300 * n, 3850])),
        ],
      },
    });

    const read = plumbing.readFixtureSymbols(ctx, sheet, { layers: [FIXT] });
    const sinks = read.symbols.filter((s) => s.kind === "sink");
    const types = {
      sink: ["SK", "sink"], water_closet: ["WC", "wc-flush-tank"],
      lavatory: ["LAV", "lavatory"], shower: ["SH", "shower"], floor_drain: ["FD", "floor-drain"],
    } as const;
    const fixtures = read.symbols.flatMap((s) => {
      if (s.kind === "locker_bank") return [];
      const [prefix, slug] = types[s.kind];
      const type = "builtin:plumbing-" + (s.kind === "sink" ? "sink-" + s.bowls : slug) + "@1";
      // A starter fixture keeps its back on local +y. A water closet's long side is its depth, so turn it to put
      // its tank where the drawing shows it. The others' long side is their width (local x), as the outline's is.
      const rotationDeg = s.kind === "water_closet" && s.backDeg !== undefined ? s.backDeg - 90 : s.rotationDeg;
      const part = equipment.place(ctx, { level: read.levelId, type, at: s.at, rotationDeg, mark: prefix + "-1" });
      return [{ id: part.id, kind: s.kind }];
    });
    const branch = routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(units.in(4), "pvc"),
      system: { id: "fixture-symbol-sanitary", kind: "sanitary", name: "Symbol exercise waste" },
      height: units.mm(-305), slope: { rise: units.in(0.25), per: units.ft(1) }, flow: "with_points",
      points: [10500, 500].map((x) => ({ x: units.mm(x), y: units.mm(-110) })),
    });
    routes.connectInto(ctx, { from: fixtures.map((f) => ({ elementId: f.id, port: "w" })), into: branch.segment(1) });
    ctx.note({ publicNote: "Read staff room symbols and connect the five fixtures to a sanitary branch." });
    ctx.label("Read staff room fixtures and count lockers separately");
    ctx.report("Fixture symbols read", {
      fixtures,
      sinks: sinks.map((s) => ({ bowls: s.bowls, evidence: s.evidence })),
      lockerBanks: read.symbols.filter((s) => s.kind === "locker_bank").map((s) => ({ leaves: s.leaves, evidence: s.evidence })),
      notes: read.notes,
    });
  },
});
