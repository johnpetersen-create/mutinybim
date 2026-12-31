/** @jest-environment node */
import { DEFAULT_SETTINGS, resolvePipingField, runHeightMm, type ModelState, type Revision, type RunSegment } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { measureIn } from "@permitzip/bim-units";
import { building, checkScriptOutput, defineScript, plumbing, routes, runScript, sliceModel, units, type PipeGradePreview, type ScriptDefinition, type SlopeRunOptions } from "../src";

const features = serverProtocol().features;
const exec = (model: ModelState, script: ScriptDefinition) => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "grade-fixture" });
const quarter = { rise: units.in(0.25), per: units.ft(1) };
const empty: ModelState = { modelId: "pipe-grade", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

/** Three 5 ft pieces in a row (s1, cut-s1, cut2-s1), level at 5 ft above a level at 2 m, plus a far pipe that joins nothing. */
async function fixture(): Promise<{ head: ModelState; s1: string; s2: string; s3: string; far: string }> {
  let head: ModelState | undefined;
  let s1 = "", far = "";
  const seed = defineScript({ kind: "route", reads: { levels: true }, parameters: {}, run(ctx) {
    const level = building.level(ctx, { id: "base", name: "Base", elevation: units.m(2) });
    const system = { id: "water", kind: "domestic_cold_water" as const, name: "Synthetic water" };
    const leg = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(units.in(1), "copper"), system, height: units.ft(5),
      points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(15), y: units.ft(0) }] });
    s1 = leg.segment(1);
    ctx.edit({ type: "split_run", idPrefix: "cut", segmentId: s1, atMm: 1524 });
    ctx.edit({ type: "split_run", idPrefix: "cut2", segmentId: "cut-s1", atMm: 1524 });
    far = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(units.in(1), "copper"), system, height: units.ft(5),
      points: [{ x: units.ft(0), y: units.ft(40) }, { x: units.ft(5), y: units.ft(40) }] }).segment(1);
  } });
  const ok = checkScriptOutput(empty, await exec(empty, seed), { features, pictures: false, onAfterEdits(next) { head = next; } });
  if (!ok.ok || !head) throw new Error("The pipe grade fixture did not build.");
  return { head, s1, s2: "cut-s1", s3: "cut2-s1", far };
}

async function preview(head: ModelState, opts: SlopeRunOptions, reads: ScriptDefinition["manifest"]["reads"] = { all: true }) {
  const script = defineScript({ kind: "route", reads, parameters: {}, run(ctx) {
    ctx.report("Grade preview", plumbing.previewPipeGrade(ctx, opts));
  } });
  const output = await exec(head, script);
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  return { output, report: output.report?.[0]?.value as PipeGradePreview };
}

/** What routes.slope actually writes with the same options. */
async function graded(head: ModelState, opts: SlopeRunOptions): Promise<ModelState> {
  let after: ModelState | undefined;
  const script = defineScript({ kind: "route", reads: { all: true }, parameters: {}, run(ctx) { routes.slope(ctx, opts); } });
  const ok = checkScriptOutput(head, await exec(head, script), { features, pictures: false, onAfterEdits(next) { after = next; } });
  if (!ok.ok || !after) throw new Error("routes.slope did not apply.");
  return after;
}

const height = (model: ModelState, id: string, end: "start" | "end") => {
  const seg = model.elements[id] as RunSegment;
  return runHeightMm(model.elements, seg.levelId, seg[end].z);
};
const mm = (m: { kind: string; value: number }) => measureIn(m as never, "mm");

let f: Awaited<ReturnType<typeof fixture>>;
beforeAll(async () => { f = await fixture(); });

it.each(["downstream", "upstream"] as const)("holds the %s end, reports both ends, and matches what routes.slope writes", async (keep) => {
  const opts: SlopeRunOptions = { segments: [f.s1, f.s2, f.s3], slope: quarter, toward: "start", keep };
  const before = JSON.stringify(f.head);
  const { output, report } = await preview(f.head, opts);
  expect(output.batches).toEqual([]);
  expect(JSON.stringify(f.head)).toBe(before);
  if (report.status !== "previewed") throw new Error(JSON.stringify(report));
  expect(report.pieces.map((p) => p.segmentId)).toEqual([f.s1, f.s2, f.s3]);
  expect(report.gradedIds.length).toBe(3);
  const drainEnd = { segmentId: f.s1, end: "start" };
  const farEnd = { segmentId: f.s3, end: "end" };
  expect(report.chain.fixed).toMatchObject(keep === "downstream" ? drainEnd : farEnd);
  expect(report.chain.free).toMatchObject(keep === "downstream" ? farEnd : drainEnd);
  expect(mm(report.chain.fixed.centreline.after)).toBeCloseTo(mm(report.chain.fixed.centreline.before), 3);
  expect(mm(report.chain.fall.before)).toBeCloseTo(0, 3);
  expect(mm(report.chain.fall.after)).toBeCloseTo(3 * 31.75, 1);
  for (const piece of report.pieces) {
    expect(piece.downstream).toBe("start");
    expect(piece.held).toBe(keep === "downstream" ? "start" : "end");
    expect(measureIn(piece.after.slope, "in/ft")).toBeCloseTo(0.25, 3);
    expect(mm(piece.after.fall)).toBeCloseTo(31.75, 1);
    // Copper type L 1 in: the invert is the listed bore's half below the centreline.
    const inset = mm(piece.after.centreline.start) - mm(piece.after.invert!.start);
    expect(inset).toBeGreaterThan(10);
    expect(inset).toBeLessThan(15);
  }
  const written = await graded(f.head, opts);
  for (const piece of report.pieces) {
    expect(mm(piece.after.centreline.start)).toBeCloseTo(height(written, piece.segmentId, "start"), 2);
    expect(mm(piece.after.centreline.end)).toBeCloseTo(height(written, piece.segmentId, "end"), 2);
  }
  expect(report.changedIds).toEqual(expect.arrayContaining([f.s1, f.s2, f.s3]));
});

it("falls toward either end of a single piece", async () => {
  for (const toward of ["start", "end"] as const) {
    const { report } = await preview(f.head, { segments: [f.far], slope: quarter, toward });
    if (report.status !== "previewed") throw new Error(JSON.stringify(report));
    expect(report.pieces[0]).toMatchObject({ downstream: toward, held: toward, graded: true });
    const other = toward === "start" ? "end" : "start";
    expect(mm(report.pieces[0]!.after.centreline[other]) - mm(report.pieces[0]!.after.centreline[toward])).toBeCloseTo(31.75, 1);
  }
});

it("gives a null invert and says so when the bore isn't listed, never assuming a wall", async () => {
  const seg = f.head.elements[f.far] as RunSegment;
  if (seg.size.shape !== "pipe") throw new Error("Expected pipe.");
  const odd: ModelState = { ...f.head, elements: { ...f.head.elements, [seg.id]: { ...seg, size: { ...seg.size, nominalMm: 29 } } } };
  const { report } = await preview(odd, { segments: [f.far], slope: quarter, toward: "end" });
  if (report.status !== "previewed") throw new Error(JSON.stringify(report));
  expect(report.pieces[0]!.before.invert).toBeNull();
  expect(report.pieces[0]!.after.invert).toBeNull();
  expect(report.chain.fixed.invert).toBeNull();
  expect(report.note).toMatch(/No listed bore/);
  expect(resolvePipingField(odd.elements, f.far, "pipe.invert_end", "metric")).toEqual({ value: null, text: "" });
});

it("refuses a gap in the chain and a fixed end held against another straight pipe", async () => {
  const gap = await preview(f.head, { segments: [f.s1, f.far], slope: quarter, toward: "start" });
  expect(gap.report).toMatchObject({ status: "refused" });
  expect(gap.output.batches).toEqual([]);
  // s2's far end joins s3 directly, so holding it would bend s3.
  const held = await preview(f.head, { segments: [f.s1, f.s2], slope: quarter, toward: "start", keep: "upstream" });
  expect(held.report).toMatchObject({ status: "refused", reason: expect.stringMatching(/joins pipe cut2-s1/) });
  const pinned = await preview(f.head, { segments: [f.s2, f.s3], slope: quarter, toward: "start", keep: "downstream" });
  expect(pinned.report).toMatchObject({ status: "refused", reason: expect.stringMatching(/joins pipe/) });
  expect(pinned.output.batches).toEqual([]);
});

it("asks for a complete read and refuses what isn't straight pipe", async () => {
  const partial = await preview(f.head, { segments: [f.far], slope: quarter }, { ids: [f.far] });
  expect(partial.report).toMatchObject({ status: "not_checked", reason: expect.stringMatching(/reads: \{ all: true \}/) });
  const level = await preview(f.head, { segments: ["base"], slope: quarter });
  expect(level.report).toMatchObject({ status: "refused" });
});

it.each([-0.25, 2.5])("refuses a slope outside the native command range (%s in/ft)", async (rise) => {
  const { report, output } = await preview(f.head, {
    segments: [f.far], toward: "end", slope: { rise: units.in(rise), per: units.ft(1) },
  });
  expect(report.status).toBe("refused");
  expect(output.batches).toEqual([]);
});

it("remembers the original low end when flattening a pressure pipe", async () => {
  const previous = await graded(f.head, { segments: [f.far], toward: "end", slope: quarter });
  const opts = { segments: [f.far], slope: { rise: units.in(0), per: units.ft(1) } };
  const { report } = await preview(previous, opts);
  if (report.status !== "previewed") throw new Error(JSON.stringify(report));
  expect(report.chain.fixed.end).toBe("end");
  const after = await graded(previous, opts);
  expect(height(after, f.far, "end")).toBe(height(previous, f.far, "end"));
  expect(mm(report.chain.free.centreline.after)).toBeCloseTo(height(after, f.far, "start"), 3);
});

it("follows native links through both halves of a split riser", async () => {
  let model: ModelState | undefined;
  const seed = defineScript({ kind: "route", reads: { levels: true }, parameters: {}, run(ctx) {
    const level = building.level(ctx, { id: "riser-base", name: "Base", elevation: units.m(2) });
    const system = { id: "water", kind: "domestic_cold_water" as const, name: "Synthetic water" };
    routes.along(ctx, {
      id: "split-riser", level, domain: "pipe", size: routes.pipe(units.in(1), "copper"), system, height: units.ft(1),
      points: [
        { x: units.ft(0), y: units.ft(0) }, { x: units.ft(5), y: units.ft(0) },
        { x: units.ft(5), y: units.ft(0), height: units.ft(6) }, { x: units.ft(10), y: units.ft(0) },
      ],
    });
    ctx.edit({ type: "split_run", idPrefix: "split-mid", segmentId: "split-riser-s2", atMm: 760 });
  } });
  const result = checkScriptOutput(empty, await exec(empty, seed), { features, pictures: false, onAfterEdits(next) { model = next; } });
  if (!result.ok || !model) throw new Error(JSON.stringify(result));
  const opts: SlopeRunOptions = { segments: ["split-riser-s1", "split-riser-s3"], toward: "start", slope: quarter };
  const { report } = await preview(model, opts);
  if (report.status !== "previewed") throw new Error(JSON.stringify(report));
  const after = await graded(model, opts);
  for (const piece of report.pieces) {
    expect(mm(piece.after.centreline.start)).toBeCloseTo(height(after, piece.segmentId, "start"), 3);
    expect(mm(piece.after.centreline.end)).toBeCloseTo(height(after, piece.segmentId, "end"), 3);
  }
});

it("a small grade adjustment over a long piece still reaches its requested end height", async () => {
  let head: ModelState | undefined;
  const seed = defineScript({ kind: "route", reads: { levels: true }, parameters: {}, run(ctx) {
    const level = building.level(ctx, { name: "Base", elevation: units.m(0) });
    routes.along(ctx, { id: "long", level, domain: "pipe", size: routes.pipe(units.in(1), "copper"), height: units.ft(5),
      system: { id: "water", kind: "domestic_cold_water" }, points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(120), y: units.ft(0) }] });
  } });
  const built = checkScriptOutput(empty, await exec(empty, seed), { features, pictures: false, onAfterEdits(next) { head = next; } });
  if (!built.ok || !head) throw new Error("The long pipe did not build.");
  const opts: SlopeRunOptions = { segments: ["long-s1"], slope: quarter, toward: "start" };
  const before = await graded(head, opts);
  const fine = { ...opts, slope: { rise: units.in(0.2509), per: units.ft(1) } };
  const { report } = await preview(before, fine);
  if (report.status !== "previewed") throw new Error(JSON.stringify(report));
  expect(report.gradedIds).toEqual(["long-s1"]);
  const after = await graded(before, fine);
  expect(height(after, "long-s1", "end") - height(before, "long-s1", "end")).toBeCloseTo(2.76, 1);
  expect(mm(report.chain.free.centreline.after)).toBeCloseTo(height(after, "long-s1", "end"), 2);
});
