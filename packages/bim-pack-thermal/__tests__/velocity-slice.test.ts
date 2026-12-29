// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, fineLengthText, unitSystemOf, type ModelState, type Primitive, type ViewElement, type ViewGraphicsContext } from "@permitzip/bim-kernel";
import { VELOCITY_SLICE_GRAPHICS, tracerSliceCommand, velocitySliceCommand } from "../src";

const view = { id: "plan", kind: "view", viewType: "floor_plan", props: { level: "Upper", scale: 50 } } as unknown as ViewElement;
const model = { modelId: "demo", settings: {}, elements: {
  plan: view, floor: { id: "floor", kind: "level", name: "Upper", elevationMm: 3000 },
  room: { id: "room", kind: "space", levelId: "floor", ceilingHeightMm: 2700, name: "Test" },
  fan: { id: "fan", kind: "part", mark: "EF-1" },
} } as unknown as ModelState;
const spec = { spaceId: "room", watchedIds: ["fan"], solver: "Synthetic", runId: "A", ranAt: "2026-04-01T00:00:00Z",
  x0Mm: 500, y0Mm: 500, zMm: 4100, dxMm: 1000, dyMm: 1000, unit: "m/s" as const,
  rows: [[0, null], [0.002, 0.15]] };

function draw(raw: unknown, m = model, width = 210) {
  const prims: Primitive[] = [];
  const ctx: ViewGraphicsContext = { model: m, view, shown: new Map(), window: { min: { x: 0, y: 0 }, max: { x: width, y: 140 } },
    prims, scale: 50, toPaper: ({ x, y }) => ({ x: x / 50, y: 100 - y / 50 }) };
  VELOCITY_SLICE_GRAPHICS.draw(ctx, raw);
  const cells = prims.filter(p => p.kind === "fill");
  VELOCITY_SLICE_GRAPHICS.drawOver?.(ctx, raw);
  return { cells, legend: prims.filter(p => p.kind === "fill").slice(cells.length), text: prims.flatMap(p => p.kind === "text" ? p.text : []).join(" ") };
}

it("maps cell centres from +X/+Y to paper, skips nulls, distinguishes zero, threshold and overflow", () => {
  const cmd = velocitySliceCommand(model, "plan", spec);
  expect(cmd.type).toBe("set_view_properties");
  const { cells, text } = draw(cmd.props.velocitySlice);
  expect(cells).toHaveLength(3);
  expect(cells[0]?.points).toContainEqual({ x: 0, y: 100 });
  expect(cells[1]?.points).toContainEqual({ x: 0, y: 60 });
  expect(new Set(cells.map(c => c.grey)).size).toBe(3);
  expect(new Set(cells.map(c => c.color)).size).toBe(3);
  expect(text).toMatch(/m\/s/);
  expect(text).toMatch(/0.002/);
  expect(text).toContain(fineLengthText(4100, unitSystemOf(model)));
  expect(text).toMatch(/Synthetic/);
  expect(draw(cmd.props.velocitySlice, model, 50).cells).toHaveLength(0);
});

it("requires the expected run and same grid, and suppresses stale cells after an input changes", () => {
  const cmd = velocitySliceCommand(model, "plan", spec);
  const m = { ...model, elements: { ...model.elements, plan: { ...view, props: { ...view.props, ...cmd.props } } } } as unknown as ModelState;
  const next = { ...spec, runId: "B", replacesRunId: "A", ranAt: "2026-04-02T00:00:00Z" };
  expect(velocitySliceCommand(m, "plan", next).viewId).toBe("plan");
  expect(velocitySliceCommand(m, "plan", { ...next, watchedIds: undefined }).props.velocitySlice.watchedIds).toContain("fan");
  for (const bad of [spec, { ...next, dxMm: 500 }, { ...next, replacesRunId: "bad" }, { ...next, ranAt: "2025-01-01T00:00:00Z" }]) {
    expect(() => velocitySliceCommand(m, "plan", bad)).toThrow();
  }
  const changed = { ...m, elements: { ...m.elements, fan: { ...m.elements[asElementId("fan")], mark: "new" } } } as unknown as ModelState;
  const stale = draw(cmd.props.velocitySlice, changed);
  expect(stale.cells).toHaveLength(0);
  expect(stale.text).toMatch(/OUT OF DATE/);
});

it.each([{ rows: [[0], [0, 1]] }, { rows: [[null]] }, { rows: [[-1]] }, { rows: [[Infinity]] }, { zMm: 10 },
  { dxMm: 0 }, { zMm: 6500 }, { watchedIds: ["gone"] }, { spaceId: "fan" }, { rows: [Array(65).fill(1)] }])("refuses bad slices %#", bad => {
  expect(() => velocitySliceCommand(model, "plan", { ...spec, ...bad })).toThrow();
});

it("keeps all 1180 in-domain samples of a 40 by 32 upper-storey grid and clips at the paper edge", () => {
  const rows = Array.from({ length: 32 }, (_, j) => Array.from({ length: 40 }, (_, i) => i >= 30 && j >= 22 ? null : 0.01));
  const cmd = velocitySliceCommand(model, "plan", { ...spec, rows, x0Mm: 0, y0Mm: 75, dxMm: 250, dyMm: 150 });
  const { cells } = draw(cmd.props.velocitySlice);
  expect(cells).toHaveLength(1180);
  expect(cells.flatMap(c => c.points).every(p => p.x >= 0 && p.y >= 0)).toBe(true);
  expect(draw({ ...cmd.props.velocitySlice, x0Mm: 1e6 }).text).toMatch(/outside/);
  expect(draw({ ...cmd.props.velocitySlice, rows: [[null]] }).cells).toHaveLength(0);
});

const trial = { ...spec, unit: "C/Cref" as const, source: "Bench", minutesAfterStop: 12, reference: "Mixed room at steady release",
  sourceColumn: 0, sourceRow: 1, rows: [[0, null], [0.1, 1.2]] };
it("compares local tracer with a fixed reference and marks the source on the plan", () => {
  const cmd = tracerSliceCommand(model, "plan", trial);
  const { cells, text } = draw(cmd.props.velocitySlice);
  expect(cells).toHaveLength(3);
  expect(cells[0]?.grey).toBeGreaterThan(cells[1]!.grey!);
  expect(cells[1]?.grey).toBeGreaterThan(cells[2]!.grey!);
  expect(text).toContain("12 min after release stopped");
  expect(text).toContain("S = Bench");
  expect(text).toContain("Mixed room at steady release");
  expect(text).toContain("10%");
  expect(text).toContain("100%+");
  expect(text).not.toContain("m/s");
  const refreshed = draw({ ...cmd.props.velocitySlice, rows: [[0, null], [0.1, 2.4]] });
  expect(refreshed.cells[1]?.grey).toBe(cells[1]?.grey);
  const m = { ...model, elements: { ...model.elements, plan: { ...view, props: { ...view.props, ...cmd.props } } } } as unknown as ModelState;
  expect(() => velocitySliceCommand(m, "plan", { ...spec, runId: "B", replacesRunId: "A", ranAt: "2026-09-01T00:00:00Z" })).toThrow(/different slice/);
  expect(() => tracerSliceCommand(m, "plan", { ...trial, runId: "B", replacesRunId: "A", ranAt: "2026-09-01T00:00:00Z", reference: "different" })).toThrow(/different slice/);
});

it.each([{ sourceColumn: 2 }, { sourceRow: 0, sourceColumn: 1 }, { source: "" }, { minutesAfterStop: -1 },
  { rows: [[0], [-1]] }, { reference: "" }])("refuses invalid tracer input %#", bad => {
  expect(() => tracerSliceCommand(model, "plan", { ...trial, ...bad })).toThrow(/Check|grid/);
});

it("keeps the room legend title, absolute elevation and mask key at the minimum plan width", () => {
  const slice = velocitySliceCommand(model, "plan", { ...spec, scale: "room" }).props.velocitySlice;
  for (const width of [170, 210]) {
    const { text } = draw(slice, model, width);
    expect(text).toContain("EXTERNAL CFD");
    expect(text).toContain("Room air speed (m/s)");
    expect(text).toContain(`Z = ${fineLengthText(spec.zMm, unitSystemOf(model))} absolute`);
    expect(text).toContain("Blank = masked");
  }
  expect(draw(slice, model, 169).cells).toHaveLength(0);
});

it("distinguishes room speeds with the same fixed bands on cells and legend", () => {
  const rows = [[0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 0.8]];
  const low = velocitySliceCommand(model, "plan", { ...spec, rows });
  expect(new Set(draw(low.props.velocitySlice).cells.map(c => c.color)).size).toBe(3);
  const cmd = velocitySliceCommand(model, "plan", { ...spec, scale: "room", rows });
  const { cells, text, legend } = draw(cmd.props.velocitySlice, model, 170);
  const [mask, ...swatches] = legend;
  expect(mask?.grey).toBe(1);
  expect(mask?.points).toContainEqual({ x: 0, y: 119 });
  expect(new Set(cells.map(c => c.color)).size).toBe(7);
  expect(cells.slice(0, 7).map(c => [c.color, c.grey])).toEqual(swatches.map(c => [c.color, c.grey]));
  expect(cells[7]?.color).toBe(cells[6]?.color);
  expect(text).toContain("Room air speed (m/s)");
  expect(text).toContain(">= 0 >= 0.05 >= 0.1 >= 0.15 >= 0.2 >= 0.3 >= 0.5");
  expect(draw({ ...cmd.props.velocitySlice, scale: "unsupported" }).cells).toHaveLength(0);
  expect(() => tracerSliceCommand(model, "plan", { ...trial, ...{ scale: "room" } })).toThrow();
});

it("retains the selected scale on refresh unless explicitly reset, with the same run and grid checks", () => {
  const cmd = velocitySliceCommand(model, "plan", { ...spec, scale: "room" });
  const m = { ...model, elements: { ...model.elements, plan: { ...view, props: { ...view.props, ...cmd.props } } } } as unknown as ModelState;
  const next = { ...spec, runId: "B", replacesRunId: "A", ranAt: "2026-04-02T00:00:00Z" };
  expect(velocitySliceCommand(m, "plan", next).props.velocitySlice).toMatchObject({ scale: "room" });
  expect(draw(velocitySliceCommand(m, "plan", { ...next, scale: "low" }).props.velocitySlice).text).toContain("0.002");
  expect(() => velocitySliceCommand(m, "plan", { ...next, dyMm: 123 })).toThrow(/same space and grid/);
  expect(() => velocitySliceCommand(m, "plan", { ...next, runId: "A" })).toThrow(/new run/);
});

describe("timed tracer snapshots", () => {
  const playback = { stopSeconds: 30, frames: [
    { seconds: 0, rows: [[0, null], [0, 0]], remainingFraction: 0 },
    { seconds: 30, rows: [[0, null], [1, 3]], remainingFraction: 0.95 },
    { seconds: 750, rows: trial.rows, remainingFraction: 0.44 },
  ] };
  const timed = { ...trial, playback };
  const outlet = { label: "EF", removedFractions: [0, 0.05, 0.56] };

  it("accepts cumulative outlet shares independently of the room inventory", () => {
    const spec = { ...timed, playback: { ...playback, outlets: [outlet] } };
    expect(tracerSliceCommand(model, "plan", spec).props.velocitySlice).toMatchObject({ playback: spec.playback });
  });

  it.each([
    { outlets: [] }, { outlets: [outlet, { label: " ef ", removedFractions: [0, 0, 0] }] },
    { outlets: [outlet, { label: "Other", removedFractions: [0, 0, 0.01] }] },
    ...[[0, 0], [0, 0.04, 0.02], [0, 0.06, 0.5], [-0.1, 0, 0]].map(removedFractions =>
      ({ outlets: [{ ...outlet, removedFractions }] })),
  ])("refuses missing, duplicate or impossible outlet shares %#", change => {
    expect(() => tracerSliceCommand(model, "plan", { ...timed, playback: { ...playback, ...change } })).toThrow();
  });

  it("preserves the printed sample and the release clock independently of local concentration", () => {
    const cmd = tracerSliceCommand(model, "plan", timed);
    const slice = cmd.props.velocitySlice;
    expect(draw(slice).cells).toEqual(draw(tracerSliceCommand(model, "plan", trial).props.velocitySlice).cells);
    expect(draw(slice).text).toContain("12 min after release stopped");
    expect(slice).toMatchObject({ playback });
    expect(trial.rows[1]?.[1]).toBe(1.2);
  });

  it.each([
    { stopSeconds: 60 }, { frames: playback.frames.slice(0, 1) }, { frames: [...playback.frames].reverse() },
    ...[{ seconds: 0 }, { rows: [[0]] }, { rows: [[0, 1], [1, 3]] }, { rows: [[0, null], [0, -1]] },
      { remainingFraction: 1.1 }, { remainingFraction: undefined }].map(change =>
      ({ frames: playback.frames.map((f, i) => i === 1 ? { ...f, ...change } : f) })),
  ])("refuses inconsistent time, geometry, masks and inventory %#", change => {
    expect(() => tracerSliceCommand(model, "plan", { ...timed, playback: { ...playback, ...change } })).toThrow();
  });

  it("requires the printed grid to match a recorded instant and bounds total sample count", () => {
    expect(() => tracerSliceCommand(model, "plan", { ...timed, rows: [[0, null], [0, 0]] })).toThrow(/print/i);
    const rows = Array.from({ length: 64 }, () => Array.from({ length: 64 }, () => 1));
    const frames = Array.from({ length: 9 }, (_, i) => ({ seconds: i * 30, rows }));
    expect(() => tracerSliceCommand(model, "plan", { ...timed, minutesAfterStop: 0, rows, playback: { stopSeconds: 30, frames } })).toThrow(/32768/);
  });
});
