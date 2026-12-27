/**
 * @jest-environment node
 *
 * #1585: Print Proof reads each schedule value in its own cell. Two items with each other's ratings print every
 * number somewhere in the table, so a check against all of the schedule's words passed them; read cell by cell,
 * both cells are wrong and both rows are named. The schedule as drawn passes, wrapped cells included.
 */
import { spanIndex } from "../src/drawing/sheet-proof";
import { DEFAULT_SETTINGS, buildViewScene, commandSchema, executeCommand, exampleFloorDrain, scheduleTextProof, sheetProof, type ModelState, type Primitive, type ScheduleDefinition, type ViewElement } from "../src";

const FT = 304.8;
type TextPrim = Extract<Primitive, { kind: "text" }>;

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = executeCommand(model, commandSchema.parse(command));
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

const LONG = "Field verify the trap primer connection before the slab pour";

/** Two items, rated 30 and 60, in a list schedule on a sheet; the second has a note that wraps in its column. */
function twoRatedRows(): ModelState {
  let m: ModelState = { modelId: "proof-1585", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const drain = exampleFloorDrain();
  const rated = { ...drain, instanceParams: [...drain.instanceParams, { name: "rating", label: "Rating", kind: "text" }, { name: "remark", label: "Remark", kind: "text" }] };
  m = run(m, { type: "place_part", partId: "d1", typeId: "test.rated", partType: rated, levelId: "L1", discipline: "plumbing", position: { x: 10 * FT, y: 10 * FT }, mark: "D1", values: { rating: "30", remark: "Typical" } });
  m = run(m, { type: "place_part", partId: "d2", typeId: "test.rated", levelId: "L1", discipline: "plumbing", position: { x: 20 * FT, y: 10 * FT }, mark: "D2", values: { rating: "60", remark: LONG } });
  const def: ScheduleDefinition = { category: "plumbing_fixture", columns: [{ field: "mark" }, { field: "rating", heading: "RATING" }, { field: "remark", heading: "REMARK", widthMm: 30 }] };
  m = run(m, { type: "create_view", viewId: "v-sched", name: "Rated items", viewType: "schedule", props: { schedule: def } });
  m = run(m, { type: "create_sheet", sheetId: "s-1", number: "P-601", name: "Schedules" });
  m = run(m, { type: "place_viewport", viewportId: "vp-1", sheetId: "s-1", viewId: "v-sched", center: { x: 300, y: 200 } });
  return m;
}

/** The schedule's printed text and frame, with the text of every primitive passed through `edit`. */
function printed(m: ModelState, edit: (t: TextPrim) => string = (t) => t.text) {
  const { scene, frame } = buildViewScene(m, "v-sched");
  const texts = scene.primitives.filter((p): p is TextPrim => p.kind === "text").map((t) => ({ ...t, text: edit(t) }));
  return { view: m.elements["v-sched"] as ViewElement, frame, texts };
}

describe("Print Proof: a schedule value prints in its own row (#1585)", () => {
  const m = twoRatedRows();

  it("passes the schedule as drawn, with a cell that wraps", () => {
    const { view, frame, texts } = printed(m);
    // The remark wraps: no one printed line holds all of it.
    expect(texts.some((t) => t.text === LONG)).toBe(false);
    expect(texts.filter((t) => LONG.includes(t.text) && t.text.length > 3).length).toBeGreaterThan(1);
    expect(scheduleTextProof(m, view, frame, texts).findings).toEqual([]);
    expect(sheetProof(m, "s-1").findings.filter((f) => f.kind === "value_mismatch")).toEqual([]);
  });

  it("flags both rows when two items print each other's ratings", () => {
    const { view, frame, texts } = printed(m, (t) => (t.text === "30" ? "60" : t.text === "60" ? "30" : t.text));
    // Every number still prints somewhere in the table.
    expect(texts.filter((t) => t.text === "30" || t.text === "60").map((t) => t.text).sort()).toEqual(["30", "60"]);
    const found = scheduleTextProof(m, view, frame, texts).findings;
    expect(found.map((f) => [f.kind, f.ids])).toEqual([
      ["value_mismatch", ["v-sched", "d1"]],
      ["value_mismatch", ["v-sched", "d2"]],
    ]);
    expect(found[0]!.message).toContain("column RATING, row 1 (d1)");
    expect(found[0]!.message).toContain('model value "30" doesn\'t print in its cell');
    expect(found[0]!.message).toContain('the sheet prints "60" there');
    expect(found[1]!.message).toContain("column RATING, row 2 (d2)");
  });

  it("flags a value that only prints in another row's cell of a different column", () => {
    // D1's remark printed in D2's remark cell (and D2's own remark gone): both remark cells are wrong.
    const { view, frame, texts } = printed(m, (t) => (t.text === "Typical" ? "" : LONG.includes(t.text) && t.text.length > 3 ? `${t.text} Typical` : t.text));
    const found = scheduleTextProof(m, view, frame, texts).findings.map((f) => f.ids);
    expect(found).toContainEqual(["v-sched", "d1"]);
  });

  it("traces each printed cell to its own row", () => {
    const { view, frame, texts } = printed(m);
    const { owners } = scheduleTextProof(m, view, frame, texts);
    const ownerOf = (s: string) => owners[texts.findIndex((t) => t.text === s)];
    expect(ownerOf("D1")).toEqual(["d1"]);
    expect(ownerOf("60")).toEqual(["d2"]);
  });
});

describe("Print Proof finds a printed line's row by binary search", () => {
  // Rows end to end, some of them empty, as a schedule lays them out.
  const sizes = [5, 5, 0, 7.5, 5, 0, 0, 12, 5];
  let y = 40;
  const rows = sizes.map((s) => [y, (y += s)] as const);
  const linear = (v: number, slack: number) => rows.findIndex(([lo, hi]) => v >= lo - slack && v <= hi + slack);

  it("picks the same row as a scan from the top, at every edge and between them", () => {
    const probes = [0, 39.98, 39.995, 40, 42.5, 45, 45.005, 50, 50.01, 57.5, 62.4, 62.5, 69, 74.5, 79.5, 79.51, 79.52, 200];
    for (const slack of [0, 0.01])
      for (const v of probes) expect([v, slack, spanIndex(v, rows, slack)]).toEqual([v, slack, linear(v, slack)]);
  });

  it("reads a 20,000-row table in a bounded walk", () => {
    let at = 0;
    const many = Array.from({ length: 20_000 }, () => [at, (at += 4.5)] as const);
    const t0 = Date.now();
    let hits = 0;
    for (let i = 0; i < 160_000; i++) if (spanIndex((i % 20_000) * 4.5 + 2, many, 0.01) === i % 20_000) hits++;
    expect(hits).toBe(160_000);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
});
