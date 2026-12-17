/**
 * @jest-environment node
 *
 * `routes.resize` with `from` / `to` on a main that carries a side tap: the
 * stretch is cut out of the main and the tap stays on the right piece. An end
 * that lands on the tap moves just clear of it, so the tap stays on the larger
 * main, and the preview says where it went.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type BimElement, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, routes, runScript, sliceModel, units, type ScriptContext, type ScriptOutput } from "../src";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const FT = 304.8;

function empty(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "resize-at-tap", revision: asRevision(1), elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

async function run(body: (ctx: ScriptContext) => void): Promise<{ out: ScriptOutput; model: ModelState }> {
  const script = defineScript({ kind: "route", parameters: {}, reads: { all: true }, run: body });
  const slice = sliceModel(empty(), script.manifest.reads, [], serverProtocol().features);
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:resize-at-tap" }));
  let model = empty();
  if (out.kind === "edits") {
    for (const batch of out.batches) {
      const done = withUpgradePolicy(() => true, () => executeCommand(model, batch));
      if (!done.ok) throw new Error(`${batch.label}: ${done.error.message}`);
      model = done.model;
    }
  }
  return { out, model };
}

const SA = { id: "sa-1", kind: "supply_air" as const, name: "Supply 1" };

/** A 40 ft 24x12 main with a 10x8 side tap 15 ft along it, resized from..to (ft) to `width` x 12. */
async function resizeAround(from: number | undefined, to: number | undefined, width: number) {
  const { out, model } = await run((ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const main = routes.along(ctx, { id: "sa-1a-main", level: "L1", domain: "duct", size: routes.rect(inch(24), inch(12)), system: SA, height: ft(10), points: [{ x: ft(0), y: ft(0) }, { x: ft(40), y: ft(0) }] });
    routes.branch(ctx, { id: "sa-1a", trunk: main.segment(1), level: "L1", domain: "duct", size: routes.rect(inch(10), inch(8)), system: SA, height: ft(10), points: [{ x: ft(15), y: ft(0) }, { x: ft(15), y: ft(-10) }] });
    routes.resize(ctx, { segments: [main.segment(1)], size: routes.rect(inch(width), inch(12)), ...(from !== undefined ? { from: ft(from) } : {}), ...(to !== undefined ? { to: ft(to) } : {}) });
  });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  const mains = Object.values(model.elements)
    .filter((e): e is RunSegment => e.kind === "run_segment" && e.systemId === "sa-1" && e.size.shape === "rect" && Math.abs(e.size.height - 304.8) < 0.01 && Math.abs(e.start.y) < 1 && Math.abs(e.end.y) < 1)
    .sort((a, b) => a.start.x - b.start.x);
  const tap = Object.values(model.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "tap");
  if (!tap?.host) throw new Error("no hosted tap");
  const host = model.elements[tap.host.segmentId] as RunSegment;
  const hostWidthIn = host.size.shape === "rect" ? Math.round(host.size.width / 25.4) : 0;
  const tapAt = host.start.x + tap.host.s;
  return { mains, hostWidthIn, tapAt, out };
}

const reports = (out: ScriptOutput) => JSON.stringify(out);

describe("routes.resize a stretch of a main that carries a side tap", () => {
  it.each([
    ["downstream of the tap", 18, 26, 24],
    ["upstream of the tap", 4, 12, 24],
    ["across the tap", 10, 20, 18],
  ])("%s keeps the tap where it was, on the piece that holds it", async (_name, from, to, widthAtTap) => {
    const r = await resizeAround(from, to, 18);
    expect(r.tapAt).toBeCloseTo(15 * FT, 0);
    expect(r.hostWidthIn).toBe(widthAtTap);
    const resized = r.mains.filter((s) => s.size.shape === "rect" && Math.round(s.size.width / 25.4) === 18);
    expect(resized).toHaveLength(1);
    expect(resized[0]?.start.x).toBeCloseTo(from * FT, 0);
    expect(resized[0]?.end.x).toBeCloseTo(to * FT, 0);
  });

  it("reducing from the tap on puts the transition just past the tap, the tap on the larger main", async () => {
    const r = await resizeAround(15, undefined, 18);
    expect(r.tapAt).toBeCloseTo(15 * FT, 0);
    expect(r.hostWidthIn).toBe(24);
    const resized = r.mains.find((s) => s.size.shape === "rect" && Math.round(s.size.width / 25.4) === 18);
    expect(resized).toBeDefined();
    expect(resized!.start.x).toBeGreaterThan(15 * FT);
    expect(resized!.start.x).toBeLessThan(17 * FT);
    expect(resized!.end.x).toBeCloseTo(40 * FT, 0);
    expect(reports(r.out)).toContain("stretch end moved off a tap");
    expect(reports(r.out)).toContain("leaving the tap on the larger main");
  });

  it("reducing up to the tap stops short of it, the tap staying on the larger main", async () => {
    const r = await resizeAround(0, 15, 18);
    expect(r.hostWidthIn).toBe(24);
    const resized = r.mains.find((s) => s.size.shape === "rect" && Math.round(s.size.width / 25.4) === 18);
    expect(resized!.end.x).toBeLessThan(15 * FT);
    expect(resized!.end.x).toBeGreaterThan(13 * FT);
  });

  it("enlarging up to the tap takes the tap onto the larger, new size", async () => {
    const r = await resizeAround(undefined, 15, 30);
    expect(r.tapAt).toBeCloseTo(15 * FT, 0);
    expect(r.hostWidthIn).toBe(30);
    const resized = r.mains.find((s) => s.size.shape === "rect" && Math.round(s.size.width / 25.4) === 30);
    expect(resized!.start.x).toBeCloseTo(0, 0);
    expect(resized!.end.x).toBeGreaterThan(15 * FT);
    expect(reports(r.out)).toContain("taking the tap onto the new, larger size");
  });
});
