/**
 * @jest-environment node
 *
 * What cold-formed steel keeps between reads: that a kept answer is the one that would be worked out, that anything it
 * comes from drops it, and that nothing else does.
 */
import { withElementReads, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { building, structural } from "@permitzip/bim-script";
import { cfsDeckOf, cfsWallOf } from "../src";
import { Asked, cfsKeptCounts, sameAnswer } from "../src/cfs/cfs-kept";
import { cfsDeckDrawing } from "../src/cfs/cfs-deck-from-model";
import { directBending, directCompression, directInertia } from "../src/cfs/cfs-direct-strength";
import { cfsGenericSections, cfsGross, parseCfsDesignation, type CfsShape } from "../src/cfs/cfs-section";
import { axialCompression, distortionalStress, effectiveBending, serviceInertia, strongAxisBending } from "../src/cfs/cfs-strength";
import { checkCfsBeam, cfsSpansSchema, placeReactions } from "../src/cfs/cfs-spans";
import { CFS_DECK_BODIES, CFS_DECK_PLAN_GRAPHICS, cfsDeckSheet } from "../src/cfs/cfs-deck-views";
import { CFS_WALL_BODY, CFS_WALL_PLAN_GRAPHICS, cfsWallSheet } from "../src/cfs/cfs-wall-views";
import { DESIGN, edit, empty, floor, ft, inch, roof, shed, SKYLIGHT, withCodes } from "./fixtures/steel-deck";

type Elements = Record<string, BimElement>;
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null));
const read = (els: Elements, set: BimElement, units?: "metric" | "imperial") => cfsDeckOf(els, set, units) ?? cfsWallOf(els, set, units);
/** The set as another object, for which nothing is kept. */
const fresh = (els: Elements, id: string, units?: "metric" | "imperial") => { const own = { ...els[id] } as BimElement; return read({ ...els, [id]: own }, own, units); };
const worked = () => cfsKeptCounts().sets.worked;
/** How many sets a step works out. */
const works = (step: () => unknown): number => { const from = worked(); step(); return worked() - from; };

const WALL_DESIGN = { method: "ASD", combination: "synthetic", loadSource: "Synthetic test loads", fyKsi: 50, fuKsi: 65, trackFuKsi: 65, materialSource: "Synthetic test steel", studAxialLb: 500, transversePsf: 15, servicePsf: 10, spanOver: 240, headerPlf: { "*": 300 } };
const walls = async (): Promise<ModelState> => withCodes(await edit(empty(), (ctx) => {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  const wall = building.wall(ctx, { id: "W", level: "L1", from: { x: ft(0), y: ft(0) }, to: { x: ft(16), y: ft(0) }, thickness: inch(6.125), height: ft(9) });
  building.wall(ctx, { id: "X", level: "L1", from: { x: ft(16), y: ft(0) }, to: { x: ft(16), y: ft(10) }, thickness: inch(6), height: ft(9) });
  building.wallOpening(ctx, { id: "O", wall, along: ft(8), sill: inch(0), width: inch(36), height: inch(80), mark: "D1" });
  for (const [id, wallId] of [["SW", "W"], ["SX", "X"]] as const) structural.steelWall(ctx, {
    wallId: `${wallId}-1`, id, layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing", header: "800S162-54", jacks: 1, kings: 1 }, design: WALL_DESIGN,
  } as Parameters<typeof structural.steelWall>[1]);
}));

const SETS = [
  ["a floor with an opening", () => floor(), "SF", "wW-1"],
  ["a gable roof on a ridge", () => roof(), "SR", "wS-1"],
  ["a shed roof with a skylight", () => shed({ holes: [SKYLIGHT] }), "SR", "wLo-1"],
  ["a wall with a door and a framed wall across its end", walls, "SW", "W-1"],
] as const;

/** The set with the stored settings changed: text for text, in whichever field holds it. */
const restated = (set: BimElement, from: string | RegExp, to: string): BimElement => {
  const values = (set as { values?: Record<string, unknown> }).values ?? {};
  let hits = 0;
  const next = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === "string" ? v.replace(from, () => { hits += 1; return to; }) : v]));
  if (!hits) throw new Error(`nothing in ${set.id} reads ${String(from)}`);
  return { ...set, values: next } as BimElement;
};

/** A slab or roof somewhere else along x: every point of it. */
const moved = (e: BimElement, by: number): BimElement => {
  const go = (v: unknown): unknown => (Array.isArray(v) ? v.map(go) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "x" && typeof x === "number" ? x + by : go(x)])) : v);
  return go(e) as BimElement;
};

describe("a section's own figures", () => {
  const shapes = cfsGenericSections().map((s) => s.shape).filter((s) => s.kind === "stud");
  const HOLES = [undefined, { depthIn: 1.5, lengthIn: 4, spacingIn: 24, endClearIn: 12 }, { depthIn: 1.5, lengthIn: 2, spacingIn: 24, endClearIn: 12 }, { depthIn: 1.25, lengthIn: 4, spacingIn: 24, endClearIn: 12 }];
  /** Every figure for one section, by both methods. */
  const figures = (s: CfsShape) => HOLES.flatMap((hole) => [33, 50].flatMap((fyKsi) => {
    const m = { fyKsi, fuKsi: 65 };
    return [24, 96].flatMap((l) => [undefined, 0.3].map((kPhi) => {
      const o = { ...(hole ? { hole } : {}), ...(kPhi ? { kPhi } : {}) };
      return [
        cfsGross(s), effectiveBending(s, fyKsi, hole), distortionalStress(s, "compression", { ...o, braceIn: l }), distortionalStress(s, "bending", { ...o, braceIn: l }), serviceInertia(s, l / 10, hole),
        strongAxisBending(s, m, { lyIn: l, ltIn: l }, o), strongAxisBending(s, m, { lyIn: l, ltIn: l }, { ...o, braced: true }), axialCompression(s, m, { lxIn: 120, lyIn: l, ltIn: l }, o),
        directBending(s, m, { lyIn: l, ltIn: l }, { hole, kPhi, direct: {} }), directCompression(s, m, { lxIn: 120, lyIn: l, ltIn: l }, { hole, kPhi, direct: {} }), directInertia(s, l / 10, { lyIn: l, ltIn: l }, { hole, kPhi, direct: {} }),
      ];
    }));
  }));

  it("are the same kept as worked out, by the Effective Width Method and by the Direct Strength Method", () => {
    expect(shapes.length).toBeGreaterThan(20);
    for (const s of shapes) {
      // A copy can change, so nothing is ever kept for it: these are worked out each time.
      const copy = { ...s };
      const before = cfsKeptCounts().sections;
      const uncached = figures(copy);
      expect(cfsKeptCounts().sections).toEqual(before);
      expect(figures(s)).toStrictEqual(uncached);
      const then = cfsKeptCounts().sections;
      expect(figures(s)).toStrictEqual(uncached);
      expect(cfsKeptCounts().sections.worked).toBe(then.worked);
    }
  });

  it("tell apart every size, stress, length, restraint and hole", () => {
    const a = parseCfsDesignation("800S162-54");
    const b = parseCfsDesignation("800S162-54", { lipIn: 0.45 });
    const c = parseCfsDesignation("800S162-54", { radiusIn: 0.12 });
    const d = parseCfsDesignation("800S162-54", { thicknessIn: 0.057 });
    if (!a.ok || !b.ok || !c.ok || !d.ok) throw new Error("a section does not read");
    expect(parseCfsDesignation("800S162-54")).toBe(a);
    // Text that only looks like a kept section with its sizes is still refused.
    for (const text of ["800S162-54|lipIn=0.45", '800S162-54","lipIn",0.45', "800S162-54,lipIn,0.45"]) expect(parseCfsDesignation(text).ok).toBe(false);
    expect(new Set([a, b, c, d].map((x) => cfsGross(x.shape).ixIn4)).size).toBe(4);
    const s = a.shape;
    const hole = { depthIn: 1.5, lengthIn: 4, spacingIn: 24, endClearIn: 12 };
    const all = [
      distortionalStress(s, "bending"), distortionalStress(s, "compression"), distortionalStress(s, "bending", { braceIn: 6 }), distortionalStress(s, "bending", { braceIn: 7 }), distortionalStress(s, "bending", { kPhi: 0.2 }),
      distortionalStress(s, "bending", { hole }), distortionalStress(s, "bending", { hole: { ...hole, lengthIn: 5 } }),
    ].map((x) => `${x.fcrdKsi}|${x.halfWaveIn}`);
    expect(new Set(all).size).toBe(all.length);
    const deep = { ...hole, depthIn: 3.2 };
    expect(new Set([effectiveBending(s, 50), effectiveBending(s, 49), effectiveBending(s, 50, deep), effectiveBending(s, 50, { ...deep, depthIn: 3.3 })].map((x) => x.ixIn4)).size).toBe(4);
  });

  it("can't be changed by whoever reads them", () => {
    const s = parseCfsDesignation("600S162-54");
    if (!s.ok) throw new Error(s.reason);
    for (const kept of [s.shape, s.shape.basis, cfsGross(s.shape), effectiveBending(s.shape, 50), distortionalStress(s.shape, "bending")]) expect(Object.isFrozen(kept)).toBe(true);
  });
});

describe.each(SETS)("%s", (_name, make, id, wallId) => {
  let els: Elements;
  beforeAll(async () => { els = (await make()).elements as Elements; });

  it("is one read however often it is asked for, and one layout in every unit system", () => {
    const set = els[id]!;
    const first = read(els, set)!;
    expect(works(() => { for (let i = 0; i < 3; i++) for (const units of [undefined, "imperial", "metric"] as const) read(els, set, units); })).toBeLessThanOrEqual(1);
    const metric = read(els, set, "metric")!;
    expect(read(els, set)).toBe(first);
    expect(read(els, set, "imperial")).toBe(first);
    expect(read(els, set, "metric")).toBe(metric);
    if (id !== "SW") {
      expect(metric.members).toBe(first.members);
      expect(cfsDeckDrawing(els, set)).toBe(first.members);
    }
    // Its words are the ones a read in those units alone would have, and nothing but words differs.
    expect(plain(metric)).toEqual(plain(fresh(els, id, "metric")));
    expect(plain({ ...metric, findings: 0, unresolved: 0 })).toEqual(plain({ ...first, findings: 0, unresolved: 0 }));
  });

  it("is worked out again for an edit it depends on, and for no other", () => {
    const set = els[id]!;
    const before = read(els, set)!;
    const wall = els[wallId] as BimElement & { kind: "wall" };
    const elsewhere = { ...wall, id: "elsewhere", start: { x: 1e6, y: 1e6 }, end: { x: 1.01e6, y: 1e6 } } as BimElement;
    const far = { ...els[id], id: "far-set" } as BimElement;
    const farSet = restated(far, new RegExp(id === "SW" ? "W-1" : id === "SF" ? "FL2" : "RF", "g"), "not-there");
    for (const after of [{ ...els }, { ...els, elsewhere }, { ...els, elsewhere, "far-set": farSet }]) {
      expect(works(() => read(after, set))).toBe(0);
      expect(read(after, set)).toBe(before);
      expect(plain(read(after, set))).toEqual(plain(fresh(after, id)));
    }
    const lower = { ...els, [wallId]: { ...wall, height: wall.height - 40 } as BimElement };
    expect(works(() => read(lower, set))).toBe(1);
    expect(plain(read(lower, set))).toEqual(plain(fresh(lower, id)));
    expect(plain(read(lower, set))).not.toEqual(plain(before));
  });

  it("reads right through a long run of edits, undos and deletions", () => {
    const start = els;
    const past: Elements[] = [start];
    let now = start;
    const step = (change: (e: Elements) => Elements) => {
      now = change(now);
      past.push(now);
      for (const units of [undefined, "metric"] as const) expect(plain(read(now, now[id]!, units))).toEqual(plain(fresh(now, id, units)));
    };
    const wall = (e: Elements) => e[wallId] as BimElement & { kind: "wall" };
    for (const by of [3, 3, -6, 25.4, -25.4]) step((e) => ({ ...e, [wallId]: { ...wall(e), height: wall(e).height + by } as BimElement }));
    for (const spacing of ["304.8", "609.6", "406.4"]) step((e) => ({ ...e, [id]: restated(e[id]!, /"spacingMm":[\d.]+/, `"spacingMm":${spacing}`) }));
    step((e) => ({ ...e, [wallId]: { ...wall(e), thickness: wall(e).thickness + 12 } as BimElement }));
    step((e) => { const { [wallId]: _gone, ...rest } = e; return rest; });
    step(() => past[4]!);
    step((e) => { const { "det-aisi_s100": _gone, ...rest } = e; return rest; });
    step(() => past[8]!);
    step(() => start);
    // Back at the start, everything is as it was.
    expect(plain(read(now, now[id]!))).toEqual(plain(fresh(start, id)));
  });

  it("goes stale for each thing its design comes from", () => {
    const set = els[id]!;
    const before = read(els, set)!;
    const method = "\"method\":\"ASD\"";
    const changes: [string, BimElement][] = [
      ["loads", restated(set, id === "SW" ? /"transversePsf":15/ : /"patternPsf":(\d+)/, id === "SW" ? '"transversePsf":16' : '"patternPsf":31')],
      ["yield strength", restated(set, /"fyKsi":50/, '"fyKsi":49')],
      ["design method", restated(set, method, '"method":"LRFD"')],
      ["Direct Strength Method", restated(set, method, `"directStrength":{},${method}`)],
      ["section", restated(set, id === "SF" ? /1000S162-54/ : id === "SW" ? /600S162-54/ : /(800|1000)S162-54/, id === "SF" ? "1000S162-68" : id === "SW" ? "600S162-68" : "1000S162-68")],
    ];
    const digests = new Set([before.digest]);
    for (const [what, changed] of changes) {
      const after = { ...els, [id]: changed };
      const r = read(after, changed)!;
      expect([what, r.digest !== before.digest]).toEqual([what, true]);
      expect([what, plain(r)]).toEqual([what, plain(fresh(after, id))]);
      digests.add(r.digest);
    }
    expect(digests.size).toBe(changes.length + 1);
    // The old set is still the old set.
    expect(read(els, set)).toBe(before);
  });

  it("goes stale when the recorded edition changes, is unconfirmed or goes", () => {
    const set = els[id]!;
    const before = read(els, set)!;
    const record = els["det-aisi_s240"] as BimElement & { kind: "determination" };
    const { determination: d } = record;
    const s240 = { ...record, determination: { ...d, edition: "2020", value: "AISI S240-2020", inputs: d.inputs.map((i) => (i.key === "edition" ? { ...i, value: "2020" } : i)) } } as BimElement;
    const draft = { ...record, determination: { ...d, status: "draft" } } as BimElement;
    const { "det-aisi_s240": _gone, ...without } = els;
    const seen = new Set([JSON.stringify(before)]);
    for (const after of [{ ...els, "det-aisi_s240": s240 }, { ...els, "det-aisi_s240": draft }, without] as Elements[]) {
      const r = read(after, set)!;
      expect(plain(r)).toEqual(plain(fresh(after, id)));
      expect(JSON.stringify(r)).not.toBe(JSON.stringify(before));
      seen.add(JSON.stringify(r));
    }
    expect(seen.size).toBeGreaterThan(2);
    expect(plain(read(els, set))).toEqual(plain(before));
    // A design is never handed from one edition to the other, whether or not its clauses name one.
    const design = (r: typeof before) => ("rows" in r ? r.rows : r.design);
    expect(design(read({ ...els, "det-aisi_s240": s240 }, set)!)).not.toBe(design(read(els, set)!));
    for (const [model, edition, not] of [[{ ...els, "det-aisi_s240": s240 }, "S240-20", "S240-15"], [els, "S240-15", "S240-20"]] as const) {
      const r = read(model as Elements, set)!;
      const cited = JSON.stringify(design(r));
      expect(r.editions.s240).toBe(edition.replace("S240-", "20"));
      if (id === "SW") expect(cited).toContain(edition);
      expect(cited).not.toContain(`"clause":"${not}`);
    }
  });

  it("tells a reader that notes what is read everything it depends on, kept or not", () => {
    const set = els[id]!;
    const own = { ...set } as BimElement;
    const model = { ...els, [id]: own };
    const first = withElementReads(model, (m) => read(m, own)).reads;
    const again = withElementReads(model, (m) => { expect(works(() => read(m, own))).toBe(0); }).reads;
    const later = { ...model };
    const next = withElementReads(later, (m) => { expect(works(() => read(m, own))).toBe(0); }).reads;
    expect(first.ids.size).toBeGreaterThan(1);
    for (const reads of [again, next]) {
      expect(reads.all).toBe(first.all);
      expect([...first.ids].filter((x) => !reads.ids.has(x))).toEqual([]);
      expect([...first.kinds].filter((x) => !reads.kinds.has(x))).toEqual([]);
      expect([...(first.hosts ?? [])].filter((x) => !reads.hosts?.has(x))).toEqual([]);
    }
  });

  it("is worked out again under other add-ons", () => {
    const set = els[id]!;
    read(els, set);
    const other = PackSet.create([]);
    expect(works(() => withPackSet(other, () => read(els, set)))).toBe(1);
    expect(works(() => withPackSet(other, () => read(els, set)))).toBe(0);
    expect(works(() => read(els, set))).toBe(1);
  });
});

it("a floor's joists go stale for a change in their holes, their product or its revision, and come back with it", async () => {
  const product = (published: object, source = "Synthetic, revision 1") => ({ products: [{ designation: "1000S162-54", maker: "Synthetic", fyKsi: 50, fuKsi: 65, source, status: "unverified" as const, selected: true, published: { areaIn2: 0.783, ixIn4: 9.95, cwIn6: 4.2, edition: "S100-16" as const, source: "Synthetic", ...published } }] });
  const punched = (lengthIn: number) => ({ layout: { punchouts: { widthIn: 1.5, lengthIn, spacingIn: 24, firstIn: 24, endClearIn: 10, bearingClearIn: 6 } } });
  const variants = await Promise.all([
    floor({ spec: product({}) }), floor({ spec: product({ ixIn4: 12 }) }), floor({ spec: product({}, "Synthetic, revision 2") }), floor({ spec: { design: { ...DESIGN, directStrength: {} }, ...product({}) } }),
    floor(punched(4)), floor(punched(3.5)), floor(),
  ]);
  const base = variants[0]!.elements as Elements;
  // Every variant's set goes into the same model in turn, twice over, as edits would.
  const seen = [...variants, ...variants].map((m) => {
    const set = m.elements["SF"]!;
    const els = { ...base, SF: set };
    const r = read(els, set)!;
    expect(r.members.length).toBeGreaterThan(0);
    expect(plain(r)).toEqual(plain(fresh(els, "SF")));
    return r;
  });
  expect(new Set(seen.map((r) => r.digest)).size).toBe(variants.length);
  expect(new Set(seen).size).toBe(variants.length);
});

describe("two bays in one model", () => {
  /** The bay again, every element of its own under another id, in its settings too. It stands in the same place, which framing doesn't mind. */
  const twice = (els: Elements): Elements => {
    const own = Object.values(els).filter((e) => e.kind !== "level" && !e.id.startsWith("det-")).map((e): string => e.id);
    const again = (v: unknown): unknown => (typeof v === "string"
      ? (own.includes(v) ? `${v}~2` : v.replace(/"([^"]+)"/g, (all, name: string) => (own.includes(name) ? `"${name}~2"` : all)))
      : Array.isArray(v) ? v.map(again) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [own.includes(k) ? `${k}~2` : k, again(x)])) : v);
    return { ...els, ...Object.fromEntries(own.map((id) => [`${id}~2`, again(els[id]) as BimElement])) };
  };
  it.each(SETS)("%s: only the bay an edit reaches is worked out again", async (_name, make, id, wallId) => {
    const bay = (await make()).elements as Elements;
    const els = twice(bay);
    // The second bay's walls stand elsewhere, so that neither bay's walls meet the other's.
    for (const e of Object.values(els)) if (e.kind === "wall" && e.id.endsWith("~2")) els[e.id] = { ...e, start: { x: e.start.x + 1e5, y: e.start.y }, end: { x: e.end.x + 1e5, y: e.end.y } } as BimElement;
    const other = `${id}~2`;
    const [one, two] = [els[id]!, els[other]!];
    if (id !== "SW") for (const e of Object.values(els)) if (["slab", "architecture.roof"].includes(e.kind) && e.id.endsWith("~2")) els[e.id] = moved(e, 1e5);
    const [first, second] = [read(els, one)!, read(els, two)!];
    expect(second.members.length).toBe(first.members.length);
    const wall = els[wallId] as BimElement & { kind: "wall" };
    const { [id]: _gone, ...without } = els;
    const edits: [string, Elements, number][] = [
      ["loads", { ...els, [id]: restated(one, id === "SW" ? /"transversePsf":15/ : /"patternPsf":(\d+)/, id === "SW" ? '"transversePsf":16' : '"patternPsf":31') }, 1],
      ["spacing", { ...els, [id]: restated(one, /"spacingMm":[\d.]+/, '"spacingMm":304.8') }, 1],
      ["wall", { ...els, [wallId]: { ...wall, height: wall.height - 40 } as BimElement }, 1],
      ["the set deleted", without, 0],
    ];
    for (const [what, after, times] of edits) {
      read(els, one); read(els, two);
      const mine = after[id];
      expect([what, mine ? works(() => read(after, mine)) : 0]).toEqual([what, times]);
      expect([what, works(() => { expect(read(after, two)).toBe(second); })]).toEqual([what, 0]);
      expect(plain(read(after, two))).toEqual(plain(fresh(after, other)));
    }
  });
});

describe("sheets, plans and solids", () => {
  it.each(SETS)("of %s are the ones a program that has just started would draw, before and after an edit", async (_name, make, id, wallId) => {
    const model = await make();
    const drawn = (m: ModelState, own: BimElement) => {
      const state = { ...m, elements: { ...m.elements, [id]: own } } as ModelState;
      const classId = (own as { classId?: string }).classId;
      const ctx = { elements: state.elements, floorMm: 0, detail: "fine" } as never;
      return plain([
        (id === "SW" ? cfsWallSheet : cfsDeckSheet)(state, { subjectId: id } as never),
        [CFS_WALL_BODY, ...CFS_DECK_BODIES].find((b) => b.classId === classId)?.solids(own, ctx),
        [CFS_WALL_PLAN_GRAPHICS, ...CFS_DECK_PLAN_GRAPHICS].find((b) => b.classId === classId)?.planGraphics(own, ctx),
      ]);
    };
    const set = model.elements[id]!;
    const was = drawn(model, set);
    const w = model.elements[wallId] as BimElement & { kind: "wall" };
    const lower = { ...model, elements: { ...model.elements, [wallId]: { ...w, height: w.height - 40 } } } as ModelState;
    const now = drawn(lower, set);
    expect(now).toEqual(drawn(lower, { ...set }));
    expect(now).not.toEqual(was);
    expect(drawn(model, set)).toEqual(was);
    expect(was).toEqual(drawn(model, { ...set }));
  });
});

describe("a beam's check", () => {
  const input = (more: object = {}) => cfsSpansSchema.parse({
    designation: "800S162-54", fyKsi: 50, fuKsi: 65, materialSource: "Synthetic", method: "ASD", spansFt: [10, 12], bearingIn: 3.5, steadyPlf: 20, patternPlf: 40, combination: "D + L", loadSource: "Synthetic",
    service: { steadyPlf: 0, patternPlf: 40, spanOver: 360, source: "Synthetic" }, braces: { topIn: "held", bottomIn: 48, source: "Synthetic" }, ...more,
  });
  const beams = () => cfsKeptCounts().beams;
  it("is kept for the same inputs, and worked out again when any one of them changes", () => {
    const first = checkCfsBeam(input());
    const from = beams();
    expect(checkCfsBeam(input())).toBe(first);
    expect(beams()).toEqual({ ...from, kept: from.kept + 1 });
    const hole = { depthIn: 1.5, lengthIn: 4, spacingIn: 24, endClearIn: 12, supportClearIn: 10 };
    const others = [
      { designation: "800S162-68" }, { fyKsi: 49.999999 }, { fuKsi: 64 }, { method: "LRFD" }, { directStrength: {} }, { spansFt: [10, 12.0000001] }, { bearingIn: 3.4 }, { steadyPlf: 20.0000001 }, { patternPlf: 41 },
      { braces: { topIn: 48, bottomIn: 48, source: "Synthetic" } }, { kPhi: { value: 0.2, source: "Synthetic" } }, { hole }, { hole: { ...hole, lengthIn: 5 } }, { count: 2 }, { dimensions: { radiusIn: 0.12, source: "Synthetic" } }, { service: undefined }, { points: [{ atFt: 4, loadLb: 100 }] },
    ].map((more) => checkCfsBeam(input(more)));
    expect(beams().kept).toBe(from.kept + 1);
    expect(new Set([first, ...others].map((x) => JSON.stringify(x))).size).toBeGreaterThan(others.length - 3);
    expect(checkCfsBeam(input(), { hung: [true, false, false] })).not.toBe(first);
    expect(checkCfsBeam(input())).toBe(first);
  });
  it("is frozen, since every member like it shares it", () => {
    const r = checkCfsBeam(input());
    if ("refused" in r) throw new Error(r.refused);
    for (const part of [r, r.checks, r.checks[0], r.reactions, r.reactions[0], r.momentsLbFt]) expect(Object.isFrozen(part)).toBe(true);
  });
  it("is not kept for a number a key can't tell from another", () => {
    const load = { steadyPlf: 10, patternPlf: 5, points: [] };
    const a = placeReactions([0, NaN], [0], load, 1);
    expect(placeReactions([0, NaN], [0], load, 1)).not.toBe(a);
    expect(placeReactions([0, 120], [0, 120], load, 1)).toBe(placeReactions([0, 120], [0, 120], load, 1));
  });
});

describe("asking a model", () => {
  const el = (id: string, more: object = {}) => ({ id, kind: "wall", ...more }) as unknown as BimElement;
  it("stands while every answer is the same", () => {
    const a = el("a"); const b = el("b");
    const ask = new Asked({ a, b });
    expect(ask.read((m) => m["a"])).toBe(a);
    expect(ask.of((m) => Object.hasOwn(m, "c"))).toBe(false);
    ask.done();
    expect(ask.stands({ a, b: el("b") })).toBe(true);
    expect(ask.stands({ a: el("a"), b })).toBe(false);
    expect(ask.stands({ a, c: b })).toBe(false);
    expect(() => ask.of((m) => m["a"])).toThrow(/asked the model something after/);
  });
  it("never stands on an answer it can't compare", () => {
    const ask = new Asked({});
    ask.of(() => ({ at: () => 1 }));
    expect(ask.done().stands({})).toBe(false);
    const listed = new Asked({ a: el("a") });
    listed.read((m) => Object.keys(m));
    expect(listed.done().stands({ a: el("a") })).toBe(false);
  });
  it("compares values all the way down", () => {
    expect(sameAnswer({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true);
    for (const [x, y] of [[{ a: 1 }, { a: 2 }], [{ a: undefined }, { b: undefined }], [{ a: 1 }, { a: 1, b: 1 }], [[1], { 0: 1, length: 1 }], [[1, 2], [1]], [null, {}], [0, -0], [new Set([1]), new Set([1])], ["1", 1]] as const) expect(sameAnswer(x, y)).toBe(false);
    expect(sameAnswer(NaN, NaN)).toBe(true);
  });
});
