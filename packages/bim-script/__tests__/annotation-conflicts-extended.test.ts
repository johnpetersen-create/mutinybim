/**
 * @jest-environment node
 *
 * Phase 5B-1: extended collision coverage and clearance. Each class is tested for what it must report and what it must
 * leave alone, at more than one drawing scale, and the standard (Phase 5A) coverage is checked to be unchanged.
 */
import {
  DEFAULT_SETTINGS,
  analyzeAnnotationConflicts,
  canonicalJson,
  executeCommand,
  withUpgradePolicy,
  type AnnotationConflictOptions,
  type AnnotationConflictReport,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, drafting, runScript, sliceModel, units, type ScriptContext } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const p = (x: number, y: number) => ({ x: units.in(x), y: units.in(y) });
const mm = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

function empty(): ModelState {
  const m: ModelState = { modelId: "ex", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const r = withUpgradePolicy(() => true, () => executeCommand(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 3048 } as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

interface Opts { readonly fit?: boolean; readonly scale?: number; readonly discipline?: string; readonly id?: string; readonly base?: ModelState }

async function build(body: (ctx: ScriptContext, view: string) => void, o: Opts = {}): Promise<ModelState> {
  const base = o.base ?? empty();
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const view = drafting.view(ctx, { name: `Detail ${o.id ?? "d-1"}`, scale: o.scale ?? 16, discipline: o.discipline ?? "structure", id: o.id ?? "d-1" });
      body(ctx, view);
      if (o.fit !== false) drafting.fitCrop(ctx, view);
    },
  });
  const slice = sliceModel(base, script.manifest.reads, [], FEATURES);
  const output = await runScript(script, { slice, values: {}, scriptHash: o.id ?? "ex" });
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  let cur = base;
  const set = new Set<string>(FEATURES);
  for (const batch of output.batches) {
    const r = withUpgradePolicy((f) => set.has(f), () => executeCommand(cur, batch as Command));
    if (!r.ok) throw new Error(`batch failed: ${r.error.message}`);
    cur = r.model;
  }
  return cur;
}

const ext = (m: ModelState, o: AnnotationConflictOptions = {}, id = "d-1"): AnnotationConflictReport => analyzeAnnotationConflicts(m, id, { extended: true, ...o });
const std = (m: ModelState, id = "d-1"): AnnotationConflictReport => analyzeAnnotationConflicts(m, id);
const ofType = (r: AnnotationConflictReport, t: string) => r.conflicts.filter((c) => c.type === t);
const note = (ctx: ScriptContext, view: string, at: [number, number], text: string, to?: [number, number], extra: Record<string, unknown> = {}) =>
  drafting.note(ctx, { view, at: p(...at), text, width: units.in(1.2), textHeight: units.in(0.09375), ...(to ? { leaders: [{ to: p(...to) }] } : {}), ...extra } as never);
const vline = (ctx: ScriptContext, view: string, x: number, y0 = 0, y1 = 18) => drafting.line(ctx, { view, from: p(x, y0), to: p(x, y1), lineStyle: "heavy" } as never);

describe("leader against drawn geometry", () => {
  it("is not reported in standard coverage, and says so", async () => {
    const m = await build((ctx, v) => {
      vline(ctx, v, 30);
      vline(ctx, v, 10);
      note(ctx, v, [40, 9], "TARGET", [10, 9]);
    });
    const r = std(m);
    expect(r.coverage).toBe("standard");
    expect(ofType(r, "leader_geometry")).toHaveLength(0);
    expect(r.unsupported.map((u) => u.class)).toContain("leader_linework");
  });

  it("reports a leader that crosses other linework on its way, and not the line it ends on", async () => {
    let across = "";
    let target = "";
    const m = await build((ctx, v) => {
      across = vline(ctx, v, 30);
      target = vline(ctx, v, 10);
      note(ctx, v, [40, 9], "TARGET", [10, 9]);
    });
    const r = ext(m);
    const hit = ofType(r, "leader_geometry");
    expect(hit).toHaveLength(1);
    expect(hit[0]!.b.itemId).toBe(across);
    expect(hit[0]!.classification).toBe("potential");
    expect(hit[0]!.severity).toBe("info");
    expect(hit[0]!.exactness).toBe("exact");
    expect(r.conflicts.some((c) => c.b.itemId === target)).toBe(false);
    expect(r.excluded.leaderTerminations).toBeGreaterThan(0);
    expect(r.analyzed.leaderTips).toBeGreaterThan(0);
  });

  it("returns the intentional termination only when permitted findings are asked for", async () => {
    let target = "";
    const m = await build((ctx, v) => {
      target = vline(ctx, v, 10);
      note(ctx, v, [40, 9], "TARGET", [10, 9]);
    });
    expect(ext(m).conflicts).toHaveLength(0);
    const all = ext(m, { includePermitted: true });
    const t = ofType(all, "leader_geometry");
    expect(t).toHaveLength(1);
    expect(t[0]!.classification).toBe("intentional");
    expect(t[0]!.b.itemId).toBe(target);
  });

  it("does not treat a leader through hatch as an error", async () => {
    const m = await build((ctx, v) => {
      drafting.region(ctx, { view: v, rect: { at: p(14, 2), width: units.in(12), height: units.in(14) }, hatch: "diagonal", boundary: false } as never);
      vline(ctx, v, 10);
      note(ctx, v, [40, 9], "TARGET", [10, 9]);
    });
    const r = ext(m);
    expect(ofType(r, "leader_geometry")).toHaveLength(0);
    expect(r.excluded.leaderThroughHatch).toBeGreaterThan(0);
    const all = ext(m, { includePermitted: true });
    expect(ofType(all, "leader_geometry").some((c) => c.classification === "permitted")).toBe(true);
  });

  it("reports uncertainty, not a verdict, when two items share the linework it crosses", async () => {
    let a = "";
    let b = "";
    const m = await build((ctx, v) => {
      a = vline(ctx, v, 30);
      b = vline(ctx, v, 30); // the same line drawn twice
      vline(ctx, v, 10);
      note(ctx, v, [40, 9], "TARGET", [10, 9]);
    });
    const r = ext(m);
    const hit = ofType(r, "leader_geometry");
    expect(hit).toHaveLength(1);
    expect(hit[0]!.classification).toBe("uncertain");
    expect(hit[0]!.b.attribution).toBe("ambiguous");
    expect(hit[0]!.b.itemId).toBeNull();
    expect(hit[0]!.b.candidates).toEqual([a, b].sort());
    expect(r.analyzed.ambiguousLinework).toBeGreaterThan(0);
  });
});

describe("annotation and filled regions", () => {
  const over = async (grey: number, mask: boolean) =>
    build((ctx, v) => {
      drafting.region(ctx, { view: v, rect: { at: p(0, 0), width: units.in(30), height: units.in(14) }, hatch: "solid", grey, boundary: false } as never);
      note(ctx, v, [4, 10], "OVER THE FILL", undefined, { mask });
    });

  it("reports unmasked text on a dark fill as a readability defect", async () => {
    const r = ext(await over(0.1, false));
    const hit = ofType(r, "annotation_region");
    expect(hit).toHaveLength(1);
    expect(hit[0]!.classification).toBe("definite");
    expect(hit[0]!.b.role).toBe("fill");
    expect(hit[0]!.areaMm2).toBeGreaterThan(0);
  });

  it("leaves text on a light fill, and masked text on any fill, alone but counts it", async () => {
    const light = ext(await over(0.9, false));
    expect(ofType(light, "annotation_region")).toHaveLength(0);
    expect(light.excluded.textOverReadableFill).toBeGreaterThan(0);
    const masked = ext(await over(0.1, true));
    expect(ofType(masked, "annotation_region")).toHaveLength(0);
    expect(masked.excluded.textOverReadableFill).toBeGreaterThan(0);
    const listed = ext(await over(0.9, false), { includePermitted: true });
    expect(ofType(listed, "annotation_region")[0]?.classification).toBe("permitted");
  });

  it("does not report standard coverage for fills", async () => {
    expect(ofType(std(await over(0.1, false)), "annotation_region")).toHaveLength(0);
  });
});

describe("symbols", () => {
  it("reports unmasked text over a detail component's linework as annotation against a symbol", async () => {
    let symbol = "";
    const m = await build((ctx, v) => {
      symbol = drafting.component(ctx, { view: v, symbol: "mechanical.hooded_louver", at: p(10, 4), width: units.in(12), height: units.in(8) } as never);
      note(ctx, v, [14, 9], "ON THE SYMBOL", undefined, { mask: false });
    });
    const r = ext(m);
    const hit = ofType(r, "annotation_symbol");
    expect(hit.length).toBeGreaterThan(0);
    expect(hit.every((c) => c.b.role === "symbol")).toBe(true);
    expect(hit[0]!.b.itemId).toBe(symbol);
    expect(ofType(std(m), "annotation_symbol")).toHaveLength(0);
  });
});

describe("dimensions", () => {
  const dim = (ctx: ScriptContext, v: string, offsetIn: number, id: string) => drafting.dimension(ctx, { view: v, from: p(0, 0), to: p(36, 0), offset: units.in(offsetIn), id } as never);

  it("reports two dimension strings lying on each other as definite, and apart as at most a note", async () => {
    const on = await build((ctx, v) => {
      drafting.rect(ctx, { view: v, at: p(0, 0), width: units.in(36), height: units.in(18), lineStyle: "wide" });
      dim(ctx, v, 0.4, "dim-a");
      dim(ctx, v, 0.4, "dim-b");
    });
    const hit = ofType(ext(on), "dimension_dimension");
    expect(hit.length).toBeGreaterThan(0);
    expect(hit.some((c) => c.classification === "definite" && c.kind === "overlap")).toBe(true);
    expect(ofType(std(on), "dimension_dimension")).toHaveLength(0);

    const apart = await build((ctx, v) => {
      drafting.rect(ctx, { view: v, at: p(0, 0), width: units.in(36), height: units.in(18), lineStyle: "wide" });
      dim(ctx, v, 0.4, "dim-a");
      dim(ctx, v, 1.4, "dim-b");
    });
    const r = ext(apart);
    expect(r.conflicts.some((c) => c.classification === "definite")).toBe(false);
  });
});

describe("clearance", () => {
  /** Two notes, the second `gapMm` of paper below the first, at the given scale. */
  async function stacked(scale: number, gapMm: number): Promise<ModelState> {
    const place = (offsetMm: number) =>
      build((ctx, v) => {
        drafting.note(ctx, { view: v, at: mm(0, 0), text: "FIRST NOTE", width: units.in(1.2), textHeight: units.in(0.09375) } as never);
        drafting.note(ctx, { view: v, at: mm(0, -offsetMm), text: "SECOND NOTE", width: units.in(1.2), textHeight: units.in(0.09375) } as never);
      }, { scale });
    // measure the paper gap at a trial offset, then move the second note by exactly the difference
    const trial = 8 * scale;
    const t = analyzeAnnotationConflicts(await place(trial), "d-1", { includeInventory: true });
    const boxes = (t.inventory ?? []).filter((e) => e.role === "note_text");
    const ys = boxes.map((b) => ({ top: Math.min(...b.paperMm.map((q) => q.y)), bottom: Math.max(...b.paperMm.map((q) => q.y)) })).sort((a, b) => a.top - b.top);
    const measured = (ys[1] as { top: number }).top - (ys[0] as { bottom: number }).bottom;
    return place(trial + (gapMm - measured) * scale);
  }

  it("reports nothing without a rule, and a finding with one, at the actual separation", async () => {
    const m = await stacked(16, 0.6);
    expect(ext(m).conflicts).toHaveLength(0);
    const r = ext(m, { clearance: { defaultMm: 1 } });
    const c = r.conflicts.filter((x) => x.kind === "clearance");
    expect(c).toHaveLength(1);
    expect(c[0]!.type).toBe("text_text");
    expect(c[0]!.clearanceMm).toBeGreaterThan(0.55);
    expect(c[0]!.clearanceMm).toBeLessThan(0.65);
    expect(c[0]!.rule).toEqual({ name: "text_text", minMm: 1 });
    expect(c[0]!.classification).toBe("potential");
    expect(r.clearanceRules).toEqual({ text_text: 1, leader_leader: 1, leader_text: 1, text_linework: 1, annotation_dimension: 1, annotation_symbol: 1, dimension_dimension: 1 });
  });

  it("means the same paper distance at 1:4, 1:16 and 1:64", async () => {
    const found: number[] = [];
    for (const s of [4, 16, 64]) {
      const r = ext(await stacked(s, 0.6), { clearance: { defaultMm: 1 } });
      const c = r.conflicts.filter((x) => x.kind === "clearance");
      expect(c).toHaveLength(1);
      found.push(c[0]!.clearanceMm as number);
    }
    for (const d of found) expect(Math.abs(d - 0.6)).toBeLessThan(0.05);
  });

  it("honours a per-class rule over the default, and a wider gap is clear", async () => {
    const m = await stacked(16, 0.6);
    expect(ext(m, { clearance: { defaultMm: 1, rules: { text_text: 0.5 } } }).conflicts).toHaveLength(0);
    expect(ext(m, { clearance: { rules: { text_text: 0.8 } } }).conflicts.filter((x) => x.kind === "clearance")).toHaveLength(1);
    const wide = await stacked(16, 3);
    expect(ext(wide, { clearance: { defaultMm: 1 } }).conflicts).toHaveLength(0);
  });

  it("a larger minimum never reports fewer findings than a smaller one", async () => {
    const m = await stacked(16, 0.6);
    const n = (mmv: number) => ext(m, { clearance: { defaultMm: mmv } }).conflicts.length;
    expect(n(0.3)).toBeLessThanOrEqual(n(1));
    expect(n(1)).toBeLessThanOrEqual(n(3));
  });

  it("checks unmasked text against nearby linework, ignores masked text, and does not repeat a crossing", async () => {
    const near = (mask: boolean, y: number, scale = 16) =>
      build((ctx, v) => {
        drafting.line(ctx, { view: v, from: mm(0, 0), to: mm(2000, 0), lineStyle: "heavy" } as never);
        drafting.note(ctx, { view: v, at: mm(100, y), text: "ABOVE THE LINE", width: units.in(1.2), textHeight: units.in(0.09375), mask } as never);
      }, { scale });
    const rule = { clearance: { rules: { text_linework: 50 } } };
    const probe = ext(await near(false, 200), rule).conflicts.find((c) => c.kind === "clearance");
    const d0 = probe?.clearanceMm as number;
    expect(d0).toBeGreaterThan(1);
    const y = 200 - (d0 - 0.5) * 16; // 0.5 mm of paper above the line
    const m = await near(false, y);
    const hit = ext(m, { clearance: { defaultMm: 1 } }).conflicts.filter((c) => c.kind === "clearance");
    expect(hit).toHaveLength(1);
    expect(hit[0]!.type).toBe("text_linework");
    expect(Math.abs((hit[0]!.clearanceMm as number) - 0.5)).toBeLessThan(0.05);
    expect(hit[0]!.b.itemId).not.toBeNull();
    // masked text breaks the line on purpose: no clearance to keep
    expect(ext(await near(true, y), { clearance: { defaultMm: 1 } }).conflicts).toHaveLength(0);
    // text that crosses the line is the crossing's finding, with no clearance finding beside it
    const crossing = ext(await near(false, 4), { clearance: { defaultMm: 1 } });
    expect(crossing.conflicts.filter((c) => c.kind === "clearance")).toHaveLength(0);
    expect(ofType(crossing, "text_linework").length).toBeGreaterThan(0);
  });

  it("measures a rotated note box by its turned outline", async () => {
    const make = (rotation: number) =>
      build((ctx, v) => {
        drafting.line(ctx, { view: v, from: mm(0, 0), to: mm(2000, 0), lineStyle: "heavy" } as never);
        drafting.note(ctx, { view: v, at: mm(100, 200), text: "LONG LABEL TEXT HERE", width: units.in(2), textHeight: units.in(0.09375), mask: false } as never);
      }).then((m) => {
        const els = { ...m.elements };
        for (const [id, e] of Object.entries(els)) if (e.kind === "drawing_item" && e.shape === "text" && e.note) els[id] = { ...e, note: { ...e.note, box: { ...e.note.box, rotation } } };
        return { ...m, elements: els } as ModelState;
      });
    const rule = { clearance: { rules: { text_linework: 400 } } };
    const flat = ext(await make(0), rule).conflicts.find((c) => c.kind === "clearance");
    const up = ext(await make(-90), rule).conflicts.find((c) => c.kind === "clearance");
    const down = ext(await make(90), rule);
    expect(flat).toBeDefined();
    // turned counter-clockwise about its top-left the box swings up and away from the line
    expect(up).toBeDefined();
    expect((up?.clearanceMm as number) > (flat?.clearanceMm as number)).toBe(true);
    // turned clockwise it swings down across the line: a crossing, and no clearance finding beside it
    expect(down.conflicts.some((c) => c.type === "text_linework" && c.kind === "crossing")).toBe(true);
    expect(down.conflicts.some((c) => c.kind === "clearance")).toBe(false);
  });

  it("applies to leaders: two leaders running close, but not two converging on one target", async () => {
    const m = await build((ctx, v) => {
      note(ctx, v, [40, 2], "ONE", [10, 2]);
      note(ctx, v, [40, 4], "TWO", [10, 4]);
    });
    const hit = ext(m, { clearance: { rules: { leader_leader: 200 } } }).conflicts.filter((c) => c.kind === "clearance");
    expect(hit.length).toBeGreaterThan(0);
    expect(hit[0]!.type).toBe("leader_leader");
    const shared = await build((ctx, v) => {
      note(ctx, v, [40, 2], "ONE", [10, 9]);
      note(ctx, v, [40, 16], "TWO", [10, 9]);
    });
    expect(ext(shared, { clearance: { rules: { leader_leader: 3 } } }).conflicts.filter((c) => c.kind === "clearance")).toHaveLength(0);
  });
});

describe("false positives, compatibility and safety", () => {
  const clean = (ctx: ScriptContext, v: string) => {
    drafting.rect(ctx, { view: v, at: p(0, 0), width: units.in(36), height: units.in(18), lineStyle: "wide" });
    note(ctx, v, [44, 3], "ONE", [36, 4]);
    note(ctx, v, [44, 9], "TWO", [36, 10]);
    note(ctx, v, [44, 15], "THREE", [36, 16]);
    drafting.dimension(ctx, { view: v, from: p(0, 0), to: p(36, 0), offset: units.in(0.4) } as never);
  };

  it("finds nothing in a clean, well-spaced detail, even with extended coverage and a clearance rule", async () => {
    const r = ext(await build(clean), { clearance: { defaultMm: 1 } });
    expect(r.conflicts).toEqual([]);
    expect(r.clean).toBe(true);
    expect(r.coverage).toBe("extended");
  });

  it("keeps every standard finding, unchanged, when coverage is extended", async () => {
    const m = await build((ctx, v) => {
      drafting.rect(ctx, { view: v, at: p(0, 0), width: units.in(36), height: units.in(18), lineStyle: "wide" });
      note(ctx, v, [40, 2], "UPPER", [30, 16]);
      note(ctx, v, [40, 14], "LOWER", [30, 2]);
      note(ctx, v, [0, 24], "FIRST NOTE");
      note(ctx, v, [2, 24], "SECOND NOTE");
    });
    const a = std(m);
    const b = ext(m);
    expect(a.conflicts.length).toBeGreaterThan(0);
    for (const c of a.conflicts) expect(b.conflicts.some((x) => x.id === c.id && x.type === c.type && x.severity === c.severity)).toBe(true);
    // standard coverage output has no 5B-1 classes
    expect(a.conflicts.every((c) => ["leader_leader", "leader_text", "text_text", "text_linework", "annotation_dimension"].includes(c.type))).toBe(true);
  });

  it("does not change the model, and gives the same answer twice", async () => {
    const m = await build((ctx, v) => {
      clean(ctx, v);
      note(ctx, v, [0, 24], "FIRST NOTE");
      note(ctx, v, [2, 24], "SECOND NOTE");
    });
    const before = canonicalJson(m);
    const o = { clearance: { defaultMm: 1 }, includePermitted: true, includeInventory: true };
    const first = canonicalJson(ext(m, o));
    expect(canonicalJson(ext(m, o))).toBe(first);
    expect(canonicalJson(m)).toBe(before);
  });

  it("analyses structural, architectural and MEP details in one model independently", async () => {
    let m = await build((ctx, v) => {
      vline(ctx, v, 30);
      vline(ctx, v, 10);
      note(ctx, v, [40, 9], "S TARGET", [10, 9]);
    }, { id: "s-1", discipline: "structure" });
    m = await build(clean, { id: "a-1", discipline: "architecture", base: m });
    m = await build((ctx, v) => {
      drafting.rect(ctx, { view: v, at: p(0, 0), width: units.in(36), height: units.in(18), lineStyle: "wide" });
      note(ctx, v, [0, 24], "MEP DUCT");
      note(ctx, v, [2, 24], "MEP PIPE");
    }, { id: "m-1", discipline: "mechanical", base: m, scale: 8 });
    expect(ofType(ext(m, {}, "s-1"), "leader_geometry")).toHaveLength(1);
    expect(ext(m, { clearance: { defaultMm: 1 } }, "a-1").conflicts).toHaveLength(0);
    expect(ofType(ext(m, {}, "m-1"), "text_text")).toHaveLength(1);
  });

  it("copes with damaged items and a missing view in extended coverage", async () => {
    const m = await build((ctx, v) => {
      clean(ctx, v);
      vline(ctx, v, 10);
    });
    const els = { ...m.elements };
    const items = Object.values(els).filter((e) => e.kind === "drawing_item");
    const line = items.find((e) => e.shape === "line");
    const text = items.find((e) => e.shape === "text");
    if (line && line.shape === "line") els[line.id] = { ...line, points: [{ x: Number.NaN, y: 0 }, { x: 5, y: 5 }] };
    if (text && text.shape === "text") els[text.id] = { ...text, points: [] };
    const damaged = { ...m, elements: els } as ModelState;
    expect(() => ext(damaged, { clearance: { defaultMm: 1 }, includeInventory: true })).not.toThrow();
    expect(() => ext(m, {}, "nope")).toThrow(/does not exist/);
    const blank = await build(() => undefined, { id: "e-1", fit: false });
    expect(ext(blank, { clearance: { defaultMm: 1 } }, "e-1").conflicts).toEqual([]);
  });
});
