/**
 * @jest-environment node
 *
 * The keys a structural plan prints, and how a column finds its footing.
 */
import { executeCommand, withUpgradePolicy, type BimElement, type ModelState, type PlanGraphic, type PlanGraphicsContext } from "@permitzip/bim-kernel";
import { installedFirstPartyPacks, PackSet, withPackSet } from "@permitzip/bim-pack";
import { FOOTING_OUTLINE_KEY, FOOTING_STEPS_KEY, outlineText, stepsText } from "../src/footing-outline";
import { footingCandidates, footingFor } from "../src/foundation-annotation";
import { beamPlanKey, columnPlanKey, foundationPlanKey, slabPlanKey } from "../src/plan-keys";
import { KEY_SIDE_KEY } from "../src/key-side";
import { deckSpanCommand } from "../src/slab-types";
import { frameSupportsOf } from "../src/frame";
import { COLUMN_TYPE, FT, twoBayFrame } from "./two-bay-frame";

const SET = PackSet.create([...installedFirstPartyPacks()]);
const inPack = <R>(fn: () => R): R => withPackSet(SET, fn);

const patch = (m: ModelState, id: string, change: Record<string, unknown>): ModelState => ({ ...m, elements: { ...m.elements, [id]: { ...(m.elements[id] as object), ...change } as unknown as BimElement } });
const withValues = (m: ModelState, id: string, values: Record<string, unknown>): ModelState => {
  const e = m.elements[id] as BimElement;
  return patch(m, id, { values: { ...("values" in e ? e.values : {}), ...values } });
};
const ctxOf = (m: ModelState, over: Record<string, unknown> = {}): PlanGraphicsContext => ({ elements: m.elements, scale: 50, levelId: "level-ground", detail: "medium", unitSystem: "imperial", discipline: "structure", connectedTo: () => null, ...over }) as unknown as PlanGraphicsContext;
type Key = (el: BimElement, ctx: PlanGraphicsContext) => readonly PlanGraphic[] | null;
const key = (face: Key, m: ModelState, id: string, over?: Record<string, unknown>) => inPack(() => face(m.elements[id] as BimElement, ctxOf(m, over)));
const words = (g: readonly PlanGraphic[] | null) => g && g.flatMap((x) => (x.form === "tag_place" ? [x.text] : []));

describe("column to footing", () => {
  const m0 = twoBayFrame() as ModelState;

  it("finds the one footing under the column by the load path's own test, and says how", () => {
    inPack(() => {
      expect(footingFor(m0, m0.elements["C1A"] as BimElement)).toEqual({ kind: "ok", footingId: "F1A", how: "geometry" });
    });
  });

  it("a column with nothing under it has no footing: none, not a nearby one", () => {
    const m = twoBayFrame({ withoutFooting: "C2B" }) as ModelState;
    inPack(() => expect(footingFor(m, m.elements["C2B"] as BimElement)).toEqual({ kind: "none" }));
  });

  it("checks the actual L footprint", () => {
    const l = [{ x: -FT, y: -FT }, { x: 5 * FT, y: -FT }, { x: 5 * FT, y: FT },
      { x: FT, y: FT }, { x: FT, y: 3 * FT }, { x: -FT, y: 3 * FT }];
    const m = withValues(m0, "F1A", { [FOOTING_OUTLINE_KEY]: outlineText(l), [FOOTING_STEPS_KEY]: stepsText([
      { thicknessMm: FT, outlines: [l] },
      { thicknessMm: 2 * FT, outlines: [[l[0]!, l[1]!, l[2]!, { x: -FT, y: FT }]] },
    ]) });
    inPack(() => {
      const col = m.elements.C1A as BimElement;
      expect(footingFor(m, col)).toMatchObject({ kind: "ok", footingId: "F1A" });
      const notch = patch(m, "C1A", { position: { x: 2 * FT, y: 2 * FT } });
      expect(footingCandidates(notch, "C1A")).toEqual([]);
    });
  });

  it("flags a named component that is no longer a footing", () => {
    const m = withValues(patch(m0, "F1A", { category: "casework", classId: undefined }), "C1A", { "struct.footing": "F1A" });
    inPack(() => expect(footingFor(m, m.elements.C1A as BimElement)).toEqual({ kind: "named_missing", name: "F1A" }));
  });

  it("two footings under a column is ambiguous until the engineer names one", () => {
    const f = m0.elements["F1A"] as BimElement & { position: { x: number; y: number } };
    const extra = { ...(f as object), id: "F1A-2", values: { mark: "F9" } } as unknown as BimElement;
    const m = { ...m0, elements: { ...m0.elements, "F1A-2": extra } } as ModelState;
    inPack(() => {
      expect(footingCandidates(m, "C1A").map((x) => x.id).sort()).toEqual(["F1A", "F1A-2"]);
      expect(footingFor(m, m.elements["C1A"] as BimElement)).toEqual({ kind: "ambiguous", candidateIds: expect.arrayContaining(["F1A", "F1A-2"]) });
      const named = withValues(m, "C1A", { "struct.footing": "F1A-2" });
      expect(footingFor(named, named.elements["C1A"] as BimElement)).toEqual({ kind: "ok", footingId: "F1A-2", how: "named" });
      const gone = withValues(m, "C1A", { "struct.footing": "F-missing" });
      expect(footingFor(gone, gone.elements["C1A"] as BimElement)).toEqual({ kind: "named_missing", name: "F-missing" });
    });
  });
});

describe("column key", () => {
  const m0 = twoBayFrame() as ModelState;

  it("is the section alone, then the base plate with its comment under it; never the column's mark", () => {
    expect(words(key(columnPlanKey, m0, "C1A"))).toEqual(["W8X31"]);
    const m = withValues(m0, "C1A", { "struct.base_plate": "BP9", "struct.base_plate_size": `PL 14"x14"x1"`, "struct.grade_note": "65 KSI" });
    expect(words(key(columnPlanKey, m, "C1A"))).toEqual(["W8X31", "BP9 - 65 KSI"]);
    expect(words(key(columnPlanKey, withValues(m0, "C1A", { "struct.base_plate": "  ", "struct.grade_note": "" }), "C1A"))).toEqual(["W8X31"]);
  });

  it("prints only on the plan where the column starts", () => {
    expect(words(key(columnPlanKey, m0, "C1A", { levelId: "level-roof" }))).toEqual([]);
  });

  function splice() {
    const base = m0.elements.C1A as BimElement;
    const top = inPack(() => frameSupportsOf(m0).columnById.get("C1A")!.topZMm);
    const rise = top - inPack(() => frameSupportsOf(m0).columnById.get("C1A")!.baseZMm);
    const upper = { ...base, id: "C1A-up", placement: { ...(base as { placement: object }).placement, levelId: "level-roof", startOffsetMm: 0, endOffsetMm: 3000, topLevelId: undefined } } as unknown as BimElement;
    const m = { ...m0, elements: { ...m0.elements, "C1A-up": upper } } as ModelState;
    expect(rise).toBeGreaterThan(0);
    return m;
  }

  it("a column carrying on from the same section below is not keyed again; a new section is", () => {
    const m = splice();
    expect(words(key(columnPlanKey, m, "C1A-up", { levelId: "level-roof" }))).toEqual([]);
    expect(words(key(columnPlanKey, withValues(m, "C1A-up", { "struct.section": "W10X33" }), "C1A-up", { levelId: "level-roof" }))).toEqual(["W10X33"]);
  });

  it("shows a change in steel grade inherited from the type or set on the upper piece", () => {
    const m = withValues(splice(), COLUMN_TYPE, { "struct.grade": "A992" });
    const roof = { levelId: "level-roof" };
    expect(words(key(columnPlanKey, m, "C1A-up", roof))).toEqual([]);
    const upper = withValues(m, "C1A-up", { "struct.grade": "A36" });
    expect(words(key(columnPlanKey, upper, "C1A-up", roof))).toEqual(["W8X31", "A36"]);
    const lower = withValues(m, "C1A", { "struct.grade": "A36" });
    expect(words(key(columnPlanKey, lower, "C1A-up", roof))).toEqual(["W8X31", "A992"]);
  });

  it("shows an upper piece's own plate and notes and respects the chosen leader side", () => {
    const m = splice();
    const roof = { levelId: "level-roof" };
    for (const field of ["struct.grade_note", "struct.base_note", "struct.base_plate", "struct.base_plate_size"]) {
      const changed = withValues(m, "C1A-up", { [field]: "Special" });
      expect(words(key(columnPlanKey, changed, "C1A-up", roof))).toEqual(["W8X31", "Special"]);
      expect(words(key(columnPlanKey, changed, "C1A-up"))).toEqual([]);
    }
    const pinned = withValues(m, "C1A-up", { [KEY_SIDE_KEY]: "up_right" });
    expect(words(key(columnPlanKey, pinned, "C1A-up", roof))).toEqual(["W8X31"]);
    const manual = withValues(m, "C1A-up", { "struct.grade_note": "65 KSI", [KEY_SIDE_KEY]: "down_right" });
    const graphics = key(columnPlanKey, manual, "C1A-up", roof);
    expect(words(graphics)).toEqual(["W8X31", "65 KSI"]);
    const leader = graphics?.find((g) => g.form === "line");
    if (!leader || leader.form !== "line") throw new Error("Missing manual leader");
    expect(leader.b.x).toBeGreaterThan(leader.a.x);
    expect(leader.b.y).toBeLessThan(leader.a.y);
  });
});

describe("footing key", () => {
  const m0 = twoBayFrame() as ModelState;

  it("leads from the footing's edge, not the column, to its mark over its top elevation", () => {
    const g = key(foundationPlanKey, m0, "F1A");
    expect(words(g)?.[1]).toBe(`0'-0"`);
    const f = m0.elements.F1A as Extract<BimElement, { kind: "component" }>;
    const leader = g?.find((x) => x.form === "line");
    if (leader?.form !== "line") throw new Error("no leader");
    expect(leader.a.y).toBeCloseTo(f.position.y + f.size.y / 2, 3);
    expect(leader.b.y).toBeGreaterThan(leader.a.y);
  });
});

describe("keys in a crowd", () => {
  // Eight 5 ft footings, 7 ft apart, each with a column.
  const m0 = twoBayFrame() as ModelState;
  const col = m0.elements.C1A as Extract<BimElement, { kind: "column" }>, ftg = m0.elements.F1A as Extract<BimElement, { kind: "component" }>;
  const crowd: Record<string, BimElement> = {};
  for (let i = 0; i < 8; i++) {
    const position = { x: (200 + 7 * (i % 4)) * FT, y: 7 * Math.floor(i / 4) * FT };
    const at = (e: BimElement) => ({ ...e, position, placement: { ...(e as { placement: object }).placement, position } }) as unknown as BimElement;
    crowd[`c${i}`] = { ...at(col), id: `c${i}` } as BimElement;
    crowd[`f${i}`] = { ...at(ftg), id: `f${i}`, size: { ...ftg.size, x: 5 * FT, y: 5 * FT } } as BimElement;
  }
  const m = { ...m0, elements: { ...m0.elements, ...crowd } } as ModelState;
  const keyOf = (mm: ModelState, id: string) => key(id.startsWith("c") ? columnPlanKey : foundationPlanKey, mm, id, { scale: 96 })!;
  type Tag = Extract<PlanGraphic, { form: "tag_place" }>;
  const tagsOf = (g: readonly PlanGraphic[]) => g.filter((x): x is Tag => x.form === "tag_place");
  const angle = (t: Tag) => (((t.rotationDeg ?? 0) % 360) + 360) % 360;

  it("turns leaders apart and never turns the words upside down", () => {
    const all = Object.keys(crowd).flatMap((id) => tagsOf(keyOf(m, id)));
    expect(all.length).toBeGreaterThanOrEqual(24);
    for (const t of all) expect(angle(t) <= 90 || angle(t) >= 270).toBe(true);
    for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) expect(Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y)).toBeGreaterThan(2 * 96);
  });

  it("a side somebody chose wins", () => {
    for (const id of ["c5", "f5"]) for (const [side, sx, sy] of [["up_left", -1, 1], ["down_right", 1, -1]] as const) {
      const mm = withValues(m, id, { [KEY_SIDE_KEY]: side });
      const leader = keyOf(mm, id).find((x) => x.form === "line");
      if (leader?.form !== "line") throw new Error("no leader");
      expect([Math.sign(leader.b.x - leader.a.x), Math.sign(leader.b.y - leader.a.y)]).toEqual([sx, sy]);
    }
  });
});

describe("beam key", () => {
  const m0 = twoBayFrame() as ModelState;
  const id = Object.values(m0.elements).find((e) => e.kind === "beam")!.id;
  const section = words(key(beamPlanKey, m0, id))![0]!;

  it("drops every part that has no value", () => {
    expect(section).toMatch(/^W\d+X\d+$/);
  });

  it("prints reactions, studs, camber and the grade in their places", () => {
    const m = withValues(m0, id, { "struct.reaction_start": 15 * 4448.2216152605, "struct.reaction_end": 12.5 * 4448.2216152605, "struct.stud_count": 20, "struct.camber": 19.05, "struct.camber_unit": "mm", "struct.grade_note": "65 KSI" });
    const w = words(key(beamPlanKey, m, id))!;
    expect(w[0]).toBe(`${section} (20) C=3/4"`);
    expect(w[1]).toContain("[65 KSI]");
    expect(w.slice(2)).toEqual(["15K", "12.5K"]);
  });
});

describe("slab key", () => {
  const BIG = [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 9000 }, { x: 0, y: 9000 }];
  const slab = (id: string, extra: object) => ({ id, kind: "slab", version: 0, authoredRev: {}, thickness: 203.2, outline: BIG, placement: { kind: "area", levelId: "level-ground", outline: BIG, offsetMm: 0, spanDirectionDeg: 90 }, ...extra }) as unknown as BimElement;
  const m0 = twoBayFrame() as ModelState;
  const m = { ...m0, elements: { ...m0.elements, S: slab("S", { values: { "material.id": "architecture.concrete_slab" } }), D: slab("D", { classId: "struct.roof_deck", values: { "struct.deck_profile": "1.5B", "struct.deck_gauge": "22" } }) } } as ModelState;

  it("a slab's top of concrete is over its note, on structural plans only", () => {
    expect(words(key(slabPlanKey, m, "S"))).toEqual([`TOSC EL = 0'-0"`, `8" CONC SLAB REINF WITH ________,`, "ON PREPARED SUBGRADE. REF THE", "GEOTECHNICAL REPORT FOR", "SUBGRADE PREPARATION AND SLAB", "CONSTRUCTION NOTES. (PROVIDE", "VAPOR RETARDER PER SPECS", "IMMEDIATELY BELOW THE SLAB)"]);
    expect(key(slabPlanKey, m, "S", { discipline: "architecture" })).toBeNull();
  });

  it("a deck's note points at a circle lined the way it spans, with no arrow or load text", () => {
    const g = key(slabPlanKey, m, "D")!;
    expect(g.filter((x) => x.form === "arc")).toHaveLength(1);
    const lines = g.filter((x) => x.form === "line");
    expect(lines).toHaveLength(10);
    for (const l of lines) if (l.form === "line") expect(l.a.x).toBeCloseTo(l.b.x, 6);
    expect(words(g)?.join(" ")).toBe("1.5B 22 GA MTL DECK");
  });

  it("turning a deck turns its symbol and the way it spans together", () => {
    const turned = inPack(() => { const r = withUpgradePolicy(() => true, () => executeCommand(m, deckSpanCommand(m.elements.D, 0)!)); if (!r.ok) throw new Error(r.error.message); return r.model; });
    expect(turned.elements.D).toMatchObject({ placement: { spanDirectionDeg: 0 } });
    for (const l of key(slabPlanKey, turned, "D")!) if (l.form === "line") expect(l.a.y).toBeCloseTo(l.b.y, 6);
  });

  it("notes on neighbouring slabs stay clear of each other", () => {
    const near = (id: string, x: number) => slab(id, { outline: [{ x, y: 0 }, { x: x + 900, y: 0 }, { x: x + 900, y: 900 }, { x, y: 900 }], values: {} });
    const mm = { ...m0, elements: { ...m0.elements, N1: near("N1", 90000), N2: near("N2", 91500) } } as ModelState;
    const box = (id: string) => { const g = key(slabPlanKey, mm, id)!.find((x) => x.form === "polyline" && x.points.length === 4)!; if (g.form !== "polyline") throw new Error("no box"); const xs = g.points.map((p) => p.x), ys = g.points.map((p) => p.y); return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] as const; };
    const [a, b] = [box("N1"), box("N2")];
    expect(a[1] <= b[0] || b[1] <= a[0] || a[3] <= b[2] || b[3] <= a[2]).toBe(true);
  });
});

it("reads a foundation mark once per placement pass, even with several possible leader sides", () => {
  const model = twoBayFrame();
  const pad = model.elements.F1A;
  if (pad?.kind !== "component") throw new Error("Missing foundation");
  let reads = 0;
  const values = { get mark() { reads++; return "F01"; } };
  const m = { ...model, elements: { ...model.elements, F1A: { ...pad, values } } };
  expect(words(key(foundationPlanKey, m, "F1A"))).toContain("F01");
  // Two placement passes plus one lookup for the supporting frame.
  expect(reads).toBeLessThanOrEqual(3);
});

it("keeps each key where a crowded plan always put it", () => {
  // Recorded before positions were tried one at a time. Keys here run into other keys, several footings and their own, and some need a longer leader.
  const spots: Readonly<Record<string, readonly [number, number]>> = {
    C1: [2400, 600], C2: [3000, 2400], F1: [1200, 2700], F2: [2700, 900], F3: [2700, 1800], F4: [2100, 3000], F5: [1200, 3000], F6: [2100, 3000],
  };
  const frame = twoBayFrame();
  const column = frame.elements.C1A, pad = frame.elements.F1A;
  if (column?.kind !== "column" || pad?.kind !== "component") throw new Error("Missing frame");
  const rest = Object.entries(frame.elements).filter(([, el]) => el.kind !== "column" && el.kind !== "component");
  const placed = Object.entries(spots).map(([id, [x, y]]) => [id, id.startsWith("C")
    ? { ...column, id, position: { x, y } }
    : { ...pad, id, position: { x, y }, placement: { ...pad.placement, position: { x, y } }, values: { mark: id } }]);
  const m = { ...frame, elements: Object.fromEntries([...rest, ...placed]) } as ModelState;
  const at = Object.keys(spots).map((id) => {
    const word = key(id.startsWith("C") ? columnPlanKey : foundationPlanKey, m, id)?.find((g) => g.form === "tag_place");
    const line = key(foundationPlanKey, m, id)?.find((g) => g.form === "line");
    const from = line?.form === "line" ? ` from ${Math.round(line.a.x)},${Math.round(line.a.y)}` : "";
    return word?.form === "tag_place" ? `${id} ${Math.round(word.at.x)},${Math.round(word.at.y)}${from}` : `${id} none`;
  });
  expect(at).toEqual([
    "C1 2002,370",
    "C2 3352,2695",
    "F1 313,1678 from 819,1938",
    "F2 3587,-122 from 3081,138",
    "F3 3816,778 from 3310,1038",
    "F4 2987,4102 from 2481,3762",
    "F5 2087,4102 from 1581,3762",
    "F6 913,1678 from 1719,2238",
  ]);
});
