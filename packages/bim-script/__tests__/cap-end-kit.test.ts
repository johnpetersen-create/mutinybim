/**
 * @jest-environment node
 *
 * #1345: `routes.capEnd` caps an open end of a straight piece where it is,
 * and `routes.trimExtend({ mode: "axis", …, cap: true })` shortens an open
 * dead leg and caps it. Each sends one `trim_extend_runs` (mode `axis`), so
 * the editor and scripts reach the same kernel command. Bad input is caught
 * in the kit with a message that says what to pass.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { checks, defineScript, kitDeclarations, queryKitNamespace, referenceTopic, routes, runScript, sliceModel, units, type OpenEndsReport } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "cap-end-kit", revision: 1 as Revision, elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

const oa = { id: "sys-oa", kind: "outside_air" as const, name: "OA" };
const drawRiser = (ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) => {
  const r = routes.along(ctx, { id: "oa", level: "L1", domain: "duct", size: routes.rect(units.in(8), units.in(8)), system: oa, height: units.ft(11), points: [{ x: units.ft(0), y: units.ft(0), height: units.ft(11) }, { x: units.ft(0), y: units.ft(0), height: units.ft(1) }] });
  routes.branch(ctx, { id: "tap", trunk: r.segment(1), level: "L1", domain: "duct", size: routes.rect(units.in(8), units.in(3)), system: oa, height: units.ft(3), points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(6), y: units.ft(0) }], capEnd: true });
  return r.segment(1);
};

describe("routes.capEnd and trimExtend cap (#1345)", () => {
  beforeAll(() => installFirstPartyAddOns());

  async function run(body: (ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) => void) {
    const script = defineScript({ kind: "route", reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] }, parameters: {}, run: (ctx) => body(ctx) });
    return runScript(script, { slice: sliceModel(baseModel(), { all: true }, [], FEATURES), values: {}, scriptHash: "sha256:cap-end-kit" });
  }

  it("caps the riser's open foot in place with one trim_extend_runs; checks.openEnds stops listing it", async () => {
    const out = await run((ctx) => {
      const piece = drawRiser(ctx);
      ctx.report("before", checks.openEnds(ctx, { ids: [piece] }));
      routes.capEnd(ctx, { at: routes.atRunEnd(piece, "bottom"), id: "foot" });
      ctx.report("after", checks.openEnds(ctx, { ids: [piece] }));
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.batches.flatMap((b) => b.commands).at(-1)).toEqual({ type: "trim_extend_runs", mode: "axis", primaryId: "oa-s1", end: "bottom", byMm: 0, cap: true, idPrefix: "foot" });
    const before = out.report?.find((r) => r.label === "before")?.value as OpenEndsReport;
    const after = out.report?.find((r) => r.label === "after")?.value as OpenEndsReport;
    expect(before.runEnds.map((e) => e.port).sort()).toEqual(["end", "start"]);
    // Only the top is still open: the foot (the piece's end, drawn top-down) is capped.
    expect(after.runEnds.map((e) => e.port)).toEqual(["start"]);
  });

  it("trimExtend with toHeight and cap shortens the open dead leg and caps it", async () => {
    const out = await run((ctx) => {
      const piece = drawRiser(ctx);
      routes.trimExtend(ctx, { mode: "axis", primaryId: piece, end: "bottom", toHeight: units.ft(2), cap: true, id: "leg" });
      ctx.report("after", checks.openEnds(ctx, { ids: [piece] }));
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.batches.flatMap((b) => b.commands).at(-1)).toMatchObject({ type: "trim_extend_runs", mode: "axis", end: "bottom", cap: true });
    expect((out.report?.find((r) => r.label === "after")?.value as OpenEndsReport).runEnds.map((e) => e.port)).toEqual(["start"]);
  });

  it("closeWith cap on a duct riser trims to the tap's end clearance and doesn't refuse its own cap", async () => {
    const out = await run((ctx) => {
      const piece = drawRiser(ctx);
      const tap = (Reflect.get(ctx.model.get(piece), "branches") as readonly string[])[0]!;
      routes.trimExtend(ctx, { mode: "axis", primaryId: piece, end: "bottom", toFitting: tap, closeWith: "cap", id: "clear" });
      const seg = ctx.model.get(piece) as unknown as { end: { z: number } };
      ctx.report("foot", Math.round(seg.end.z * 10) / 10);
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.report?.find((r) => r.label === "foot")?.value).toBeCloseTo(3 * 304.8 - 300, 0);
  });

  it("says what to pass when the end isn't a straight piece's end", async () => {
    await expect(run((ctx) => routes.capEnd(ctx, { at: routes.atConnector("rtu-1", "supply") }))).rejects.toThrow(/routes\.capEnd caps the end of a straight piece: pass at: routes\.atRunEnd\(pieceId, "end"\)/);
    await expect(run((ctx) => routes.capEnd(ctx, { at: routes.atRunEnd("oa-s1", "middle") }))).rejects.toThrow(/"middle" isn't an end of a straight piece; say "start", "end", "top" or "bottom"/);
    await expect(run((ctx) => routes.trimExtend(ctx, { mode: "single", primaryId: "a", targetIds: ["b"], cap: true }))).rejects.toThrow(/`cap` applies only to mode "axis"/);
  });

  it("is in the reference: search, declarations and the cap recipe", () => {
    expect(queryKitNamespace("routes", "cap open end")?.functions.map((e) => e.name)).toContain("routes.capEnd");
    expect(kitDeclarations()).toMatch(/capEnd\(ctx: ScriptContext, opts: CapEndOptions\): void/);
    expect(kitDeclarations()).toMatch(/interface CapEndOptions \{ readonly at: RouteEnd; readonly id\?: string \}/);
    expect(kitDeclarations()).toMatch(/readonly cap\?: boolean;/);
    expect(JSON.stringify(referenceTopic("cap an open end"))).toMatch(/routes\.capEnd/);
  });
});
