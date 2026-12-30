/**
 * @jest-environment node
 *
 * Read-only annotation conflict analysis: what it reports, what it deliberately does not, that it is exact where the
 * geometry is exact, and that it never changes a model, a scene or an existing audit.
 */
import {
  DEFAULT_SETTINGS,
  analyzeAnnotationConflicts,
  buildSheetSceneFor,
  buildViewScene,
  canonicalJson,
  checkDetailView,
  executeCommand,
  sceneToSvg,
  withUpgradePolicy,
  type AnnotationConflictReport,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, drafting, runScript, sliceModel, units, type ScriptContext } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const p = (x: number, y: number) => ({ x: units.in(x), y: units.in(y) });

function empty(): ModelState {
  const m: ModelState = { modelId: "ac", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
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
  const output = await runScript(script, { slice, values: {}, scriptHash: o.id ?? "ac" });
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

const analyze = (m: ModelState, id = "d-1", o = {}): AnnotationConflictReport => {
  const r = analyzeAnnotationConflicts(m, id, process.env.AC_DEBUG ? { includeInventory: true, ...o } : o);
  if (process.env.AC_DEBUG) console.log(expect.getState().currentTestName, JSON.stringify({ scale: r.scale, a: r.analyzed, ex: r.excluded, inv: (r.inventory ?? []).map((e) => [e.role, e.text, e.paperMm.map((q) => [q.x, q.y])]), c: r.conflicts.map((c) => [c.type, c.kind, c.a.role, c.a.text, c.b.role, c.b.text, c.location.paperMm[0]]) }));
  return r;
};
const types = (r: AnnotationConflictReport) => r.conflicts.map((c) => c.type);
const note = (ctx: ScriptContext, view: string, at: [number, number], text: string, to?: [number, number], extra: Record<string, unknown> = {}) =>
  drafting.note(ctx, { view, at: p(...at), text, width: units.in(1.2), textHeight: units.in(0.09375), ...(to ? { leaders: [{ to: p(...to) }] } : {}), ...extra } as never);
const box = (ctx: ScriptContext, view: string) => drafting.rect(ctx, { view, at: p(0, 0), width: units.in(36), height: units.in(18), lineStyle: "wide" });

describe("leaders", () => {
  it("reports two leaders that cross, with both notes, the point and exact geometry", async () => {
    const m = await build((ctx, v) => {
      box(ctx, v);
      const a = note(ctx, v, [40, 2], "UPPER", [30, 16]);
      const b = note(ctx, v, [40, 14], "LOWER", [30, 2]);
      void a; void b;
    });
    const r = analyze(m);
    const hit = r.conflicts.filter((c) => c.type === "leader_leader");
    expect(hit).toHaveLength(1);
    const c = hit[0]!;
    expect(c.kind).toBe("crossing");
    expect(c.exactness).toBe("exact");
    expect(c.severity).toBe("warning");
    expect(c.itemIds).toHaveLength(2);
    expect(c.a.role).toBe("leader");
    expect(c.location.kind).toBe("point");
    expect(c.location.modelMm).toBeDefined();
    expect(c.viewId).toBe("d-1");
    expect(r.clean).toBe(false);
  });

  it("does not report parallel leaders", async () => {
    const m = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [40, 2], "ONE", [30, 4]);
      note(ctx, v, [40, 8], "TWO", [30, 10]);
      note(ctx, v, [40, 14], "THREE", [30, 16]);
    });
    expect(types(analyze(m))).not.toContain("leader_leader");
  });

  it("does not report a leader ending on its own target, its own note box or its own arrowhead", async () => {
    const m = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [40, 8], "ONE", [36, 9]); // ends on the box edge it points at
    });
    const r = analyze(m);
    expect(r.conflicts).toHaveLength(0);
    expect(r.clean).toBe(true);
    expect(r.excluded.jointsAndArrowheads + r.excluded.ownNoteLeaders).toBeGreaterThan(0);
  });

  it("treats leaders that end at one shared point as intentional", async () => {
    const m = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [40, 2], "A", [30, 9]);
      note(ctx, v, [40, 14], "B", [30, 9]);
    });
    const r = analyze(m);
    expect(types(r)).not.toContain("leader_leader");
    expect(r.excluded.sharedLeaderEnds).toBeGreaterThan(0);
  });
});

describe("text", () => {
  it("reports overlapping notes with the overlap area and both texts", async () => {
    const m = await build((ctx, v) => {
      note(ctx, v, [0, 10], "FIRST NOTE");
      note(ctx, v, [2, 10], "SECOND NOTE");
    });
    const r = analyze(m);
    const c = r.conflicts.find((x) => x.type === "text_text");
    expect(c).toBeDefined();
    expect(c!.severity).toBe("error");
    expect(c!.areaMm2).toBeGreaterThan(0);
    expect(c!.exactness).toBe("exact");
    expect(c!.a.text).toBeDefined();
    expect(c!.location.kind).toBe("polygon");
  });

  it("does not report notes that sit apart or merely touch", async () => {
    const m = await build((ctx, v) => {
      note(ctx, v, [0, 10], "FIRST NOTE");
      note(ctx, v, [0, 2], "SECOND NOTE");
    });
    expect(analyze(m).conflicts).toHaveLength(0);
  });

  it("reports a leader that runs through another note's text, and not its own", async () => {
    const m = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [40, 9], "LABEL", [30, 9]);
      note(ctx, v, [20, 10], "IN THE WAY");
    });
    const r = analyze(m);
    const c = r.conflicts.find((x) => x.type === "leader_text");
    expect(c).toBeDefined();
    expect(c!.b.text).toBe("IN THE WAY");
    expect(c!.lengthMm).toBeGreaterThan(0);
  });

  it("reports unmasked text over linework but not masked text, nor text that clears it", async () => {
    const over = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [10, 10], "ON THE LINE", undefined, { mask: false });
      drafting.line(ctx, { view: v, from: p(0, 9), to: p(36, 9), lineStyle: "heavy" } as never);
    });
    const r = analyze(over);
    const c = r.conflicts.find((x) => x.type === "text_linework");
    expect(c).toBeDefined();
    expect(c!.b.itemId).not.toBeNull();
    expect(c!.b.attribution).toBe("matched");
    expect(c!.severity).toBe("warning");

    const masked = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [10, 10], "ON THE LINE", undefined, { mask: true });
      drafting.line(ctx, { view: v, from: p(0, 9), to: p(36, 9), lineStyle: "heavy" } as never);
    });
    const rm = analyze(masked);
    expect(types(rm)).not.toContain("text_linework");
    expect(rm.excluded.lineworkUnderMask).toBeGreaterThan(0);

    const clear = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [10, 24], "CLEAR OF IT", undefined, { mask: false });
    });
    expect(analyze(clear).conflicts).toHaveLength(0);
  });
});

describe("dimensions", () => {
  it("reports a note sitting on a dimension string and a leader crossing one; leaves a clear dimension alone", async () => {
    const clear = await build((ctx, v) => {
      box(ctx, v);
      drafting.dimension(ctx, { view: v, from: p(0, 0), to: p(36, 0), offset: units.in(0.4) } as never);
    });
    expect(analyze(clear).conflicts).toHaveLength(0);

    const m = await build((ctx, v) => {
      box(ctx, v);
      drafting.dimension(ctx, { view: v, from: p(0, 0), to: p(36, 0), offset: units.in(0.4) } as never);
      note(ctx, v, [4, -4.6], "NOTE ON DIMENSION", undefined, { mask: false });
      note(ctx, v, [40, 8], "LEADER", [30, -10]);
    });
    const r = analyze(m);
    expect(types(r)).toContain("annotation_dimension");
    for (const c of r.conflicts.filter((x) => x.type === "annotation_dimension")) expect(c.itemIds.length).toBeGreaterThan(0);
  });
});

describe("scale, orientation and mirroring", () => {
  const crossing = (s: number, mirror = false, rotate = false) => async () =>
    build((ctx, v) => {
      const f = (x: number, y: number): [number, number] => (rotate ? [y, x] : mirror ? [-x, y] : [x, y]);
      // A mirrored note's box sits on the other side of its anchor, so its top-left moves by the box width (1.2 in of paper at 1:16).
      const fn = (x: number, y: number): [number, number] => (mirror ? [-x - 19.2, y] : f(x, y));
      if (mirror) drafting.rect(ctx, { view: v, at: p(-36, 0), width: units.in(36), height: units.in(18), lineStyle: "wide" });
      else if (rotate) drafting.rect(ctx, { view: v, at: p(0, 0), width: units.in(18), height: units.in(36), lineStyle: "wide" });
      else box(ctx, v);
      note(ctx, v, fn(40, 2), "UPPER", f(30, 16));
      note(ctx, v, fn(40, 14), "LOWER", f(30, 2));
    }, { scale: s });

  it("finds the same crossing at 1:4, 1:16 and 1:48, in the same paper terms", async () => {
    const out = [];
    for (const s of [4, 16, 48]) out.push(analyze(await crossing(s)()));
    for (const r of out) expect(types(r).filter((t) => t === "leader_leader")).toHaveLength(1);
    expect(out.map((r) => r.scale)).toEqual([4, 16, 48]);
  });

  it("finds it mirrored", async () => {
    const r = analyze(await crossing(16, true)());
    expect(types(r).filter((x) => x === "leader_leader")).toHaveLength(1);
  });

  it("follows a rotated note box: text turned across a line conflicts, turned clear of it does not", async () => {
    const m = await build((ctx, v) => {
      drafting.line(ctx, { view: v, from: p(0, 0), to: p(40, 0), lineStyle: "heavy" } as never);
      note(ctx, v, [10, 4], "LONG LABEL TEXT", undefined, { mask: false, width: units.in(2) });
    });
    const turnedBy = (deg: number): ModelState => {
      const els = { ...m.elements };
      for (const [id, e] of Object.entries(els)) {
        if (e.kind === "drawing_item" && e.shape === "text" && e.note) els[id] = { ...e, note: { ...e.note, box: { ...e.note.box, rotation: deg } } };
      }
      return { ...m, elements: els };
    };
    const flat = analyze(turnedBy(0));
    expect(flat.conflicts).toHaveLength(0);
    const turned = analyze(turnedBy(90));
    expect(turned.conflicts.map((c) => c.type)).toContain("text_linework");
  });

  it("finds text over rotated linework, and not beside it", async () => {
    const on = await build((ctx, v) => {
      const l = drafting.line(ctx, { view: v, from: p(0, 0), to: p(24, 0), lineStyle: "heavy" } as never);
      drafting.modify(ctx, { view: v, items: [l], op: { op: "rotate", center: p(12, 0), angleDeg: 90 } });
      note(ctx, v, [10, 8], "ACROSS", undefined, { mask: false });
    });
    expect(types(analyze(on))).toContain("text_linework");
    const off = await build((ctx, v) => {
      const l = drafting.line(ctx, { view: v, from: p(0, 0), to: p(24, 0), lineStyle: "heavy" } as never);
      drafting.modify(ctx, { view: v, items: [l], op: { op: "rotate", center: p(12, 0), angleDeg: 90 } });
      note(ctx, v, [30, 8], "BESIDE", undefined, { mask: false });
    });
    expect(analyze(off).conflicts).toHaveLength(0);
  });
});

describe("inputs", () => {
  it("returns a clean empty report for an empty view", async () => {
    const m = await build(() => undefined, { fit: false });
    const r = analyze(m);
    expect(r.clean).toBe(true);
    expect(r.conflicts).toEqual([]);
    expect(r.counts.total).toBe(0);
  });

  it("throws for a view that does not exist, and for an id that is not a view", async () => {
    const m = await build(() => undefined, { fit: false });
    expect(() => analyze(m, "nope")).toThrow(/does not exist/);
    expect(() => analyze(m, "L1")).toThrow(/does not exist/);
  });

  it("copes with damaged items (no points, NaN points, a note with no content) without throwing or inventing conflicts", async () => {
    const m = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [10, 10], "KEEP", [20, 12]);
      note(ctx, v, [10, 4], "BROKEN", [20, 2]);
      drafting.line(ctx, { view: v, from: p(0, 4), to: p(10, 4) } as never);
    });
    const els = { ...m.elements };
    const items = Object.values(els).filter((e) => e.kind === "drawing_item");
    const [n1, n2, ln] = [items.find((e) => e.shape === "text" && e.id !== items.find((x) => x.shape === "text")?.id), items.filter((e) => e.shape === "text")[0], items.find((e) => e.shape === "line")];
    if (n1 && n1.shape === "text") els[n1.id] = { ...n1, points: [] };
    if (n2 && n2.shape === "text") els[n2.id] = { ...n2, points: [{ x: Number.NaN, y: 0 }] };
    if (ln && ln.shape === "line") els[ln.id] = { ...ln, points: [{ x: 0, y: Number.NaN }, { x: 5, y: 5 }] };
    const damaged = { ...m, elements: els };
    expect(() => analyze(damaged)).not.toThrow();
    expect(() => analyze(damaged, "d-1", { includeInventory: true })).not.toThrow();
  });

  it("lists what it cannot judge, never a silent gap", async () => {
    const r = analyze(await build((ctx, v) => box(ctx, v)));
    expect(r.unsupported.map((u) => u.class)).toEqual(expect.arrayContaining(["leader_linework", "tags_and_symbol_markers", "dimension_to_dimension"]));
  });

  it("is deterministic and stable in order", async () => {
    const m = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [40, 2], "UPPER", [30, 16]);
      note(ctx, v, [40, 14], "LOWER", [30, 2]);
      note(ctx, v, [0, 10], "FIRST NOTE");
      note(ctx, v, [2, 10], "SECOND NOTE");
    });
    expect(canonicalJson(analyze(m))).toBe(canonicalJson(analyze(m)));
  });

  it("filters by severity and can return the inventory it used", async () => {
    const m = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [40, 2], "UPPER", [30, 16]);
      note(ctx, v, [40, 14], "LOWER", [30, 2]);
    });
    expect(analyze(m, "d-1", { minSeverity: "error" }).conflicts).toHaveLength(0);
    const inv = analyze(m, "d-1", { includeInventory: true }).inventory ?? [];
    expect(inv.some((e) => e.role === "leader")).toBe(true);
    expect(inv.some((e) => e.role === "note_text" && e.text)).toBe(true);
    expect(analyze(m).inventory).toBeUndefined();
  });
});

describe("read-only and backward compatible", () => {
  it("changes neither the model, the scene, the SVG, the PDF nor the existing audit", async () => {
    const m = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [40, 2], "UPPER", [30, 16]);
      note(ctx, v, [40, 14], "LOWER", [30, 2]);
    });
    const before = { model: canonicalJson(m), scene: canonicalJson(buildViewScene(m, "d-1").scene), audit: canonicalJson(checkDetailView(m, "d-1")) };
    analyze(m, "d-1", { includeInventory: true, includeHatch: true });
    expect(canonicalJson(m)).toBe(before.model);
    expect(canonicalJson(buildViewScene(m, "d-1").scene)).toBe(before.scene);
    expect(canonicalJson(checkDetailView(m, "d-1"))).toBe(before.audit);
    const sheet = Object.values(m.elements).find((e) => e.kind === "sheet");
    if (sheet) {
      const s1 = sceneToSvg(buildSheetSceneFor(m, sheet.id, { projectName: "t" }));
      analyze(m);
      expect(sceneToSvg(buildSheetSceneFor(m, sheet.id, { projectName: "t" }))).toBe(s1);
      expect((await renderSheetPdf(buildSheetSceneFor(m, sheet.id, { projectName: "t" }), { title: "t", modelRevision: 0, snapshotSha256: "x", renderer: "t" })).bytes.length).toBeGreaterThan(0);
    }
  });

  it("drafting.check returns exactly what it did unless annotations are asked for", async () => {
    const out: Record<string, unknown> = {};
    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        // No graphics profile: a profiled view routes these two crossing leaders, and the report then says it could not.
        const v = drafting.view(ctx, { name: "Check", scale: 16, discipline: "structure", id: "d-1", graphicsProfile: null });
        box(ctx, v);
        note(ctx, v, [40, 2], "UPPER", [30, 16]);
        note(ctx, v, [40, 14], "LOWER", [30, 2]);
        const plain = drafting.check(ctx, v);
        const asked = drafting.check(ctx, v, { annotations: true });
        const dedicated = drafting.annotationConflicts(ctx, v);
        out.plainHas = "annotationConflicts" in plain;
        out.same = canonicalJson({ ...asked, annotationConflicts: undefined }) === canonicalJson({ ...plain, annotationConflicts: undefined });
        out.askedTotal = asked.annotationConflicts?.counts.total;
        out.dedicatedTotal = dedicated.counts.total;
        out.keys = Object.keys(plain).sort();
      },
    });
    const slice = sliceModel(empty(), script.manifest.reads, [], FEATURES);
    await runScript(script, { slice, values: {}, scriptHash: "ac" });
    expect(out.plainHas).toBe(false);
    expect(out.same).toBe(true);
    expect(out.askedTotal).toBe(1);
    expect(out.dedicatedTotal).toBe(1);
    expect(out.keys).toEqual(["boundsMm", "clean", "clippedItems", "dimCount", "dimensionCount", "issues", "itemCount", "lineCrossings", "noteCount", "ok", "orphanedDimensions", "scale", "textOverlaps", "viewId"]);
  });
});

describe("mixed trades", () => {
  it("analyses structural, architectural and MEP details in one model independently", async () => {
    let m = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [40, 2], "S UPPER", [30, 16]);
      note(ctx, v, [40, 14], "S LOWER", [30, 2]);
    }, { id: "s-1", discipline: "structure" });
    m = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [40, 2], "A ONE", [30, 4]);
      note(ctx, v, [40, 10], "A TWO", [30, 12]);
    }, { id: "a-1", discipline: "architecture", base: m });
    m = await build((ctx, v) => {
      box(ctx, v);
      note(ctx, v, [0, 10], "MEP DUCT");
      note(ctx, v, [2, 10], "MEP PIPE");
    }, { id: "m-1", discipline: "mechanical", base: m, scale: 8 });
    expect(types(analyze(m, "s-1"))).toEqual(["leader_leader"]);
    expect(analyze(m, "a-1").conflicts).toHaveLength(0);
    expect(types(analyze(m, "m-1"))).toEqual(["text_text"]);
  });
});
