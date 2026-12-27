/**
 * Fixture tags read from a plumbing plan and placed as fixtures.
 *
 * A synthetic vector PDF plumbing plan of a 4 x 3 m toilet room, at 1:50,
 * is linked onto its own exercise level. Its text carries four fixture tags (WC-1, WC-2,
 * LAV-1, SK-1) and a floor drain tag, FD-1, that this script does not ask
 * for. `documents.readDrawingTags` reads the tags asked for, with where each
 * sits in the model and how many times each mark appears. The script then
 * places one fixture per tag, with the tag as its mark.
 *
 * A second linked sheet maps each prefix to a fixture description. The
 * project maps those descriptions to approved part types. A fixture lands where its tag's text sits: the
 * read does not look for the fixture's symbol yet.
 *
 * Run with `bim_run_script` or `npm run example -- plumbing-plan-tags`.
 */
import { defineScript, building, documents, equipment, units } from "@permitzip/bim-script";

/** Model millimetres per PDF point at 1:50. */
const MM_PER_PT = (25.4 / 72) * 50;
/** A plan point in millimetres, as a PDF point on the sheet (the plan's corner 100 pt in from the sheet's). */
const pt = (xMm: number, yMm: number) => ({ x: 100 + xMm / MM_PER_PT, y: 100 + yMm / MM_PER_PT });
const line = (a: readonly [number, number], b: readonly [number, number]) => {
  const p = pt(a[0], a[1]);
  const q = pt(b[0], b[1]);
  return { x1: p.x, y1: p.y, x2: q.x, y2: q.y, layer: "PDF-VECTOR" };
};
const box = (x: number, y: number, w: number, h: number) => [
  line([x, y], [x + w, y]),
  line([x + w, y], [x + w, y + h]),
  line([x + w, y + h], [x, y + h]),
  line([x, y + h], [x, y]),
];
const text = (s: string, xMm: number, yMm: number) => ({ ...pt(xMm, yMm), text: s, height: 7, layer: "PDF-TEXT" });

/** Project-approved types by description from the second sheet. */
const TYPES: Readonly<Record<string, string>> = {
  "Water closet": "builtin:plumbing-wc-flush-tank@1",
  Lavatory: "builtin:plumbing-lavatory@1",
  Sink: "builtin:plumbing-sink-1@1",
};

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["drawing_underlay", "part_type", "part", "view"] },
  run(ctx) {
    const level = building.level(ctx, { name: "Fixture exercise", elevation: units.mm(30000) });
    const plan = documents.linkCad(ctx, {
      name: "P-101 Plumbing Plan.pdf",
      format: "pdf",
      page: 1,
      host: { kind: "level", level },
      paperScale: "1:50",
      vectors: {
        layers: [{ name: "PDF-VECTOR" }, { name: "PDF-TEXT" }],
        segments: [
          ...box(0, 0, 4000, 3000), // the room
          ...box(400, 2300, 400, 700), // WC-1
          ...box(1400, 2300, 400, 700), // WC-2
          ...box(2800, 2550, 500, 450), // LAV-1
          ...box(3300, 300, 600, 500), // SK-1
          ...box(1950, 1450, 100, 100), // the floor drain
        ],
        texts: [
          text("WC-1", 600, 2100),
          text("WC-2", 1600, 2100),
          text("LAV-1", 3050, 2350),
          text("SK-1", 3600, 1000),
          text("FD-1", 2000, 1300),
          text("TOILET 101", 1500, 700),
        ],
      },
    });

    const cell = (x: number, y: number, value: string) => ({ x, y, text: value, height: 7, layer: "TABLE" });
    const table = documents.linkCad(ctx, {
      name: "P-601 Fixture Schedule.pdf", format: "pdf", page: 1, host: { kind: "level", level },
      modelAt: { x: units.mm(6000), y: units.mm(0) }, paperScale: "1:50",
      vectors: { layers: [{ name: "TABLE" }], segments: [{ x1: 0, y1: 0, x2: 200, y2: 0, layer: "TABLE" }],
        texts: [cell(10, 80, "PREFIX"), cell(70, 80, "FIXTURE"), cell(10, 60, "WC"), cell(70, 60, "Water closet"),
          cell(10, 40, "LAV"), cell(70, 40, "Lavatory"), cell(10, 20, "SK"), cell(70, 20, "Sink")] },
    });
    const source = documents.readDrawingSchedule(ctx, table, { edges: [0, 60, 200], minY: 10, maxY: 70, rowTolerance: 1 });
    if (source.notes.length) throw new Error(source.notes.join(" "));
    const schedule = new Map<string, string>();
    for (const { cells } of source.rows) {
      const prefix = cells[0]!.toUpperCase();
      const type = TYPES[cells[1]!];
      if (!Object.hasOwn(TYPES, cells[1]!) || !type || schedule.has(prefix)) throw new Error("Check fixture mapping for " + prefix);
      schedule.set(prefix, type);
    }
    const read = documents.readDrawingTags(ctx, plan, { prefixes: Array.from(schedule.keys()) });
    const placed = read.tags.map((tag) => {
      const type = schedule.get(tag.prefix);
      if (!type) throw new Error(`No schedule type for ${tag.mark}.`);
      return equipment.place(ctx, { level: read.levelId, type, at: tag.at, mark: tag.mark }).id;
    });

    const view = documents.schedule(ctx, { name: "Linked fixture review", classes: ["mep.plumbing_fixture"],
      levels: ["Fixture exercise"], columns: ["mark", "family", "type_name"], sort: ["mark"] });
    const scheduled = documents.scheduleRows(ctx, view).rows.filter(row => row.element && placed.includes(row.element)).map(row => row.cells.mark);
    if (scheduled.length !== placed.length || read.counts.some(c => scheduled.filter(mark => mark === c.mark).length !== c.count)) {
      throw new Error("Check fixture marks against the linked plan before applying.");
    }
    ctx.note({ publicNote: "Place the scheduled fixtures at their plan tags and report unmapped prefixes." });
    ctx.label("Place fixtures from the tags on a plumbing plan");
    ctx.report("Fixture tags read", { counts: read.counts, placed: placed.length, scheduled, notes: read.notes });
  },
});
