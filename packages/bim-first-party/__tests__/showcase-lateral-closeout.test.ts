/**
 * @jest-environment node
 *
 * Phase 6 closeout on a disposable copy of the Showcase S-612 house: footing reactions summed with their signs, each
 * way at once, before any envelope; a line ties to a diaphragm only where it is under it in plan (a floor moved clear,
 * a slot cut along a wall); and a review goes stale when a diaphragm's hole moves, a wall's type is reassigned or the
 * Code of Record's source changes (the digests are lateralReviewSignatures').
 */
import { activePackSet, contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withModelStatePacks, withPackSet } from "@permitzip/bim-kernel/packs";
import { commandSchema, executeCommand, HOST_VOID_POINT, withUpgradePolicy, type BimElement, type Command, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { lateralReviewValues, lateralSettingValues, lateralSystemOf, readLateralSettings, type ChordPath } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { LATERAL_SHOWCASE_IDS } from "../src/seed/showcase-lateral";

const model = createShowcaseDemoModel("showcase-s612-closeout");
const ids = LATERAL_SHOWCASE_IDS;
const LB = 4.4482216152605;
const IN = 25.4;
const el = (m: ModelState, id: string): BimElement => {
  const e = m.elements[id];
  if (!e) throw new Error(`${id} missing`);
  return e;
};
const read = (m: ModelState) => {
  const r = withModelStatePacks(m, () => lateralSystemOf(m.elements, el(m, ids.system)));
  if (!r) throw new Error("no read");
  return r;
};
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const setValues = (m: ModelState, values: Readonly<Record<string, string | null>>) => run(m, { type: "set_element_values", elementIds: [ids.system], values } as Command);
const errors = (m: ModelState) => read(m).findings.filter((f) => f.severity === "error").map((f) => f.code);
const patch = (m: ModelState, ...els: BimElement[]): ModelState => ({ ...m, elements: { ...m.elements, ...Object.fromEntries(els.map((e) => [e.id, e])) } });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

/** The floor slab with a new outline and holes (a disposable copy: no command reshapes a slab in place). */
const floorAs = (m: ModelState, outline: readonly Vec2[], holes: readonly (readonly Vec2[])[]): ModelState => {
  const f = el(m, ids.floor);
  if (f.kind !== "slab" || f.placement?.kind !== "area") throw new Error("floor is not an area slab");
  return patch(m, { ...f, outline: [...outline], placement: { ...f.placement, outline: [...outline], holes: holes.map((h) => [...h]) } } as BimElement);
};
const floorBox = (m: ModelState) => {
  const f = el(m, ids.floor);
  if (f.kind !== "slab") throw new Error("floor is not a slab");
  const xs = f.outline.map((p) => p.x);
  const ys = f.outline.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};
const reviewed = (m: ModelState) => {
  const rv = lateralReviewValues({ by: "Synthetic Engineer, PE", date: "2026-12-23", source: "Synthetic package", ...read(m).signatures }, ["*"]);
  if ("refused" in rv) throw new Error(rv.refused);
  const out = setValues(m, rv.values);
  expect(read(out).review.state).toBe("current");
  return out;
};
const pads = (c: ChordPath) => (c.to.kind === "foundation" ? c.to.id.split("/") : []);

describe("S-612 closeout: footing reactions", () => {
  it("sums every chord landing on a footing with its sign, each way at once, and takes the envelope only after", () => {
    const r = read(model);
    let mixed = 0;
    for (const f of r.foundations) {
      const landing = r.chords.filter((c) => c.caseId === f.caseId && pads(c).includes(f.id));
      const asStated = landing.reduce((t, c) => t + c.vertical.asStated / pads(c).length, 0);
      const reversed = landing.reduce((t, c) => t + c.vertical.reversed / pads(c).length, 0);
      expect(f.vertical.asStated).toBeCloseTo(asStated, 3);
      expect(f.vertical.reversed).toBeCloseTo(reversed, 3);
      expect(f.uplift).toBeCloseTo(Math.max(0, -asStated, -reversed), 3);
      expect(f.compression).toBeCloseTo(Math.max(0, asStated, reversed), 3);
      if (landing.some((c) => c.vertical.asStated < 0) && landing.some((c) => c.vertical.asStated > 0)) {
        mixed += 1;
        // Uplift and compression on one footing at once net out: less than the forces' magnitudes added.
        expect(Math.abs(f.vertical.asStated)).toBeLessThan(landing.reduce((t, c) => t + Math.abs(c.vertical.asStated) / pads(c).length, 0));
      }
    }
    // The strip footings each take both ends of the segments over them: the case this guards.
    expect(mixed).toBeGreaterThan(0);
  });

  it("lifts the end the shear rocks off: an upper x segment's west end in x as stated, its east end reversed", () => {
    const r = read(model);
    // The upper x segment with the most tension in x-wind (the full-width north wall's dead load outweighs its own).
    const d = r.demands.filter((x) => x.caseId === "x-wind" && /^R[AB]-/.test(x.segmentId)).sort((a, b) => b.tension - a.tension)[0];
    const s = r.segments.find((x) => x.id === d?.segmentId);
    if (!d || !s) throw new Error("no upper x segment");
    expect(d.tension).toBeGreaterThan(0);
    const westEnd = s.a.x < s.b.x ? "start" : "end";
    const chord = (end: string) => r.chords.find((c) => c.caseId === "x-wind" && c.from === `${s.id}:${end}`);
    const west = chord(westEnd);
    const east = chord(westEnd === "start" ? "end" : "start");
    if (!west || !east) throw new Error("no chords");
    expect(west.vertical.asStated).toBeLessThan(0);
    expect(east.vertical.asStated).toBeGreaterThan(0);
    expect(west.vertical.reversed).toBeGreaterThan(0);
    expect(east.vertical.reversed).toBeLessThan(0);
    // The roof storey has nothing above: the lifting end is the segment's own −T, the other its own +C, and reversed
    // they swap (the same segment, the same dead load).
    expect(-west.vertical.asStated).toBeCloseTo(d.tension, 3);
    expect(east.vertical.asStated).toBeCloseTo(d.compression, 3);
    expect(-east.vertical.reversed).toBeCloseTo(d.tension, 3);
    expect(d.fromAbove).toEqual({ tension: 0, compression: 0 });
  });
});

describe("S-612 closeout: a line holds up a diaphragm only where it is under it", () => {
  it("a floor moved clear of the walls is held by none of them, and the roof storey stands on nothing", () => {
    const b = floorBox(model);
    const shift = 20_000;
    const m = floorAs(model, rect(b.x0 + shift, b.y0, b.x1 + shift, b.y1), []);
    const r = read(m);
    const off = r.findings.filter((f) => f.code === "line-off-diaphragm");
    expect(off.map((f) => /Line (\w+)/.exec(f.message)?.[1]).sort()).toEqual(["F1", "F2", "FA", "FB"]);
    expect(errors(m)).toContain("line-on-nothing");
    expect(r.complete).toBe(false);
    // Nothing is handed to a line that isn't there: all of it is unresolved, none reaches a footing, and it balances.
    for (const e of r.equilibrium) {
      expect(Math.abs(e.atFoundations / LB)).toBeLessThan(0.01);
      expect(e.unresolved / LB).toBeCloseTo(e.applied / LB, 3);
    }
    expect(r.lineResults.some((x) => x.lineId.startsWith("F"))).toBe(false);
  });

  it("a slot cut through the floor along the north wall cuts that line off it, and the wall above off its floor", () => {
    const b = floorBox(model);
    // The north lower wall's centreline is 2 3/4 in. in from the north edge. Widen the floor 2 ft past the walls so the
    // slot can run their whole length inside it.
    const y = b.y1 - 2.75 * IN;
    const m = floorAs(model, rect(b.x0 - 24 * IN, b.y0, b.x1 + 24 * IN, b.y1 + 24 * IN), [rect(b.x0 - 12 * IN, y - 12 * IN, b.x1 + 12 * IN, y + 12 * IN)]);
    const r = read(m);
    const off = r.findings.filter((f) => f.code === "line-off-diaphragm");
    expect(off).toHaveLength(1);
    expect(off[0]?.message).toContain("Line FB");
    expect(off[0]?.ids).toContain(ids.lowerWalls[1]);
    // FB takes none of the floor's force; the upper north wall over the slot stands on nothing.
    expect(r.lineResults.some((x) => x.lineId === "FB")).toBe(false);
    expect(r.lines.find((l) => l.id === "RB")?.standsOn.kind).toBe("nothing");
    expect(r.lines.find((l) => l.id === "RA")?.standsOn).toEqual({ kind: "diaphragm", id: ids.floor });
  });
});

describe("S-612 closeout: the floor's own holes and the voids hosted in it", () => {
  it("cuts the floor diaphragm by a shaft an add-on hosts in the slab, and reads it again when the shaft changes", () => {
    const b = floorBox(model);
    const cx = (b.x0 + b.x1) / 2;
    const cy = (b.y0 + b.y1) / 2;
    const profile = rect(cx - 24 * IN, cy - 48 * IN, cx + 24 * IN, cy + 48 * IN);
    const shaftPack = definePack({ id: "zz", name: "Slab shaft fixture", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(HOST_VOID_POINT, [{ kind: "zz.shaft", label: "Shaft", hostKinds: ["slab"], voidOf: (el: BimElement, host: BimElement) => ({ elementId: el.id, hostId: host.id, profile, role: "open" as const }) }]),
    ]);
    const shaft = { id: "s612-shaft", kind: "zz.shaft", version: 1, authoredRev: {}, hostId: ids.floor } as unknown as BimElement;
    const withShaft = patch(model, shaft);
    const floorOf = (m: ModelState) => withModelStatePacks(m, () => withPackSet(PackSet.create([...activePackSet().packs, shaftPack]), () => {
      const r = read(m);
      return { floor: r.diaphragms.find((d) => d.id === ids.floor), dependsOn: r.dependsOn, review: r.signatures.geometry };
    }));
    const without = floorOf(model);
    const cut = floorOf(withShaft);
    // 4 ft by 8 ft out of the floor: its area, and its hole.
    expect(((without.floor?.areaMm2 ?? 0) - (cut.floor?.areaMm2 ?? 0)) / (48 * IN * 96 * IN)).toBeCloseTo(1, 3);
    expect(cut.floor?.shape.holes).toContainEqual(profile);
    // The read names the shaft, so an edit to it reruns the checks and the sheet, and a review sees the hole.
    expect(cut.dependsOn).toContain("s612-shaft");
    expect(cut.review).not.toBe(without.review);
  });
});

describe("S-612 closeout: what the review covers", () => {
  it("goes stale when a hole in the floor moves, though it is still one hole", () => {
    const b = floorBox(model);
    const cx = (b.x0 + b.x1) / 2;
    const cy = (b.y0 + b.y1) / 2;
    const stair = (dx: number) => rect(cx - 18 * IN + dx, cy - 60 * IN, cx + 18 * IN + dx, cy + 60 * IN);
    const base = reviewed(floorAs(model, rect(b.x0, b.y0, b.x1, b.y1), [stair(0)]));
    const moved = read(floorAs(base, rect(b.x0, b.y0, b.x1, b.y1), [stair(24 * IN)]));
    expect(moved.review.state).toBe("stale");
    expect(moved.review.changed).toContain("geometry");
  });

  it("goes stale on capacities when a wall is given another type, even one stated the same", () => {
    const s = readLateralSettings(el(model, ids.system)).settings;
    const sw1 = s.wallTypes.SW1;
    if (!s.basis || !sw1) throw new Error("no basis or SW1");
    const withSw2 = lateralSettingValues({ ...s, basis: s.basis, wallTypes: { ...s.wallTypes, SW2: sw1 } });
    if ("refused" in withSw2) throw new Error(withSw2.refused);
    const base = reviewed(setValues(model, withSw2.values));
    const swapped = lateralSettingValues({ ...s, basis: s.basis, wallTypes: { ...s.wallTypes, SW2: sw1 }, lines: s.lines.map((l) => (l.id === "FA" ? { ...l, walls: l.walls.map((w) => ({ ...w, type: "SW2" })) } : l)) });
    if ("refused" in swapped) throw new Error(swapped.refused);
    const r = read(setValues(base, swapped.values));
    expect(r.review.state).toBe("stale");
    expect(r.review.changed).toEqual(["capacities"]);
  });

  it("goes stale on the forces (stated under the Code of Record) when the record's source changes", () => {
    const base = reviewed(model);
    const det = el(base, "det-code-structural-asce7");
    if (det.kind !== "determination") throw new Error("not a determination");
    const changed = { ...det, determination: { ...det.determination, inputs: det.determination.inputs.map((i) => (i.key === "source_reference" ? { ...i, value: "Synthetic revised adoption record; illustrative only" } : i)) } } as BimElement;
    const r = read(patch(base, changed));
    expect(r.codeOfRecord.ok).toBe(true);
    expect(r.review.state).toBe("stale");
    expect(r.review.changed).toEqual(["forces"]);
  });
});
