/**
 * @jest-environment node
 *
 * An edit to a record other elements' quantities read (a type, a room, a
 * level, a door) reaches those elements, in the carried takeoff and in a
 * change comparison, though their own records are unchanged.
 */
import {
  asElementId,
  carryTakeoff,
  changedBetween,
  deltaDigest,
  freezeElements,
  quantityDeltaFromReads,
  quantityDeltasBetween,
  readForQuantityDelta,
  stateAt,
  takeoffTotals,
  type BimElement,
  type ModelState,
  type QuantityDelta,
} from "../src";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";
import { RATING_KIND_POINT, type RatingKindRow } from "../src/registry/rating-kind-point";
import { historyOf, rng, type Step } from "./o8-fixtures";
import { commit, FT, levelRecord, modelOf, openingRecord, typeRecord, wallRecord } from "./q7-fixtures";

type Elements = ModelState["elements"];

const SYSTEM = "firm:cost_codes";
const coded = (code: string) => ({ classification: [{ system: SYSTEM, code }] });
const record = (r: Record<string, unknown>): BimElement => ({ version: 1, authoredRev: {}, ...r }) as unknown as BimElement;
const wallType = (massKg: number, code = "W1") => typeRecord("t", "Partition", { values: { "qto.unit_mass": massKg }, ...coded(code) });
const wall = (id: string, extra: Record<string, unknown> = {}) => wallRecord(id, { x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { typeId: asElementId("t"), ...extra });
const room = (id: string, m2: number) => record({ id, kind: "room", number: id, name: id, outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }], areaSqM: m2 });
const spaceOf = (id: string, ...roomIds: string[]) => record({ id, kind: "space", number: id, name: id, bounds: { kind: "rooms", roomIds }, origin: { kind: "manual" } });
const level = (id: string, elevationMm: number) => record({ id, kind: "level", name: id, elevationMm });
const column = (id: string, levelId: string) => record({ id, kind: "column", material: "steel", position: { x: 0, y: 0 }, size: { x: 300, y: 300 }, placement: { kind: "point", levelId, position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0 } });

const lines = (elements: Elements) =>
  takeoffTotals(elements)
    .map((t) => `${t.key}=${t.value.toFixed(6)}:${t.elementCount}`)
    .sort();
const rows = (deltas: readonly QuantityDelta[]) => deltas.map((d) => ({ measure: d.measure, group: d.group, delta: Math.round(d.delta * 1e6) / 1e6 }));
const total = (elements: Elements, measure: string) => takeoffTotals(elements).reduce((sum, t) => (t.measure.key === measure ? sum + t.value : sum), 0);

/** `before` with some records written or (null) removed, its takeoff carried rather than rebuilt. */
function edit(before: Elements, change: Readonly<Record<string, BimElement | null>>): Elements {
  takeoffTotals(before);
  const after: Record<string, BimElement> = { ...before };
  for (const [id, el] of Object.entries(change)) {
    if (el) after[id] = el;
    else delete after[id];
  }
  carryTakeoff(before, after, Object.keys(change));
  return after;
}

describe("a change comparison follows a shared type", () => {
  const before = modelOf([wallType(100), wall("w1"), wall("w2")]).elements;

  it("shows the weight a type edit adds to its instances", () => {
    const after = { ...before, t: wallType(200) };
    expect(rows(quantityDeltasBetween(before, after, ["t"], { all: true }))).toEqual([{ measure: "qto.mass", group: `code:${SYSTEM}:W1`, delta: 200 }]);
  });

  it("moves the instances from the old cost code to the new one", () => {
    const after = { ...before, t: wallType(100, "W2") };
    expect(rows(quantityDeltasBetween(before, after, ["t"]))).toEqual([
      { measure: "qto.length", group: `code:${SYSTEM}:W1`, delta: -6.096 },
      { measure: "qto.length", group: `code:${SYSTEM}:W2`, delta: 6.096 },
    ]);
  });

  it("names the instances behind the row, and shows no row for a renamed type", () => {
    const [row] = quantityDeltasBetween(before, { ...before, t: wallType(200) }, ["t"], { all: true, explain: true });
    expect(row?.contributors?.map((c) => [c.elementId, c.before, c.after])).toEqual([["w1", 100, 200], ["w2", 100, 200]]);
    expect(quantityDeltasBetween(before, { ...before, t: typeRecord("t", "Renamed", { values: { "qto.unit_mass": 100 }, ...coded("W1") }) }, ["t"], { all: true })).toEqual([]);
  });
});

describe("a carried takeoff equals a fresh one", () => {
  it("when a room a space is made from changes, by record and by command", () => {
    const m = modelOf([levelRecord(), room("r", 10), spaceOf("s", "r")]);
    const after = edit(m.elements, { r: room("r", 20) });
    expect(lines(after)).toEqual(lines({ ...after }));
    expect(total(after, "qto.area")).toBe(40);
    expect(rows(quantityDeltasBetween(m.elements, after, ["r"])).map((r) => r.delta)).toEqual([10, 10]);

    const outline = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }];
    const next = commit(m, { type: "set_element_placement", elementId: "r", placement: { kind: "area", levelId: "lvl-1", outline, offsetMm: 0, vertical: "top" } });
    expect(lines(next.elements)).toEqual(lines({ ...next.elements }));
  });

  it("when a level moves, is added or is removed, for the columns that stop at it", () => {
    const start = modelOf([level("L1", 0), level("L2", 4000), column("c", "L1")]).elements;
    const moved = edit(start, { L2: level("L2", 5000) });
    const added = edit(moved, { L15: level("L15", 2000) });
    const removed = edit(added, { L15: null });
    expect([start, moved, added, removed].map((e) => total(e, "qto.length"))).toEqual([4, 5, 2, 5]);
    expect(rows(quantityDeltasBetween(moved, added, ["L15"], { all: true })).find((r) => r.measure === "qto.length")?.delta).toBe(-3);
  });

  function boundedRoom(): Elements {
    const outline = [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 10 * FT }];
    const space = record({ id: "s", kind: "space", number: "s", name: "s", ceilingHeightMm: 3000, bounds: { kind: "bounded", levelId: "lvl-1", outline, boundary: [{ elementId: "w1", start: outline[0], end: outline[1] }] }, origin: { kind: "manual" } });
    return modelOf([levelRecord(), wallType(100), wall("w1"), space]).elements;
  }

  it("remeasures a bounded space when only the wall type gains or loses a rating", () => {
    const rating: RatingKindRow = {
      id: "zztest.resistance", label: "Resistance", unit: "hour", parameterKeys: ["zztest.hours"],
      read(el, elements) {
        const type = "typeId" in el && typeof el.typeId === "string" ? elements[el.typeId] : undefined;
        const hours = type && "values" in type ? (type.values as Record<string, unknown> | undefined)?.["zztest.hours"] : undefined;
        return typeof hours === "number" ? hours : null;
      },
    };
    const set = PackSet.create([definePack({ id: "zztest", name: "Ratings", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(RATING_KIND_POINT, [rating])])]);
    withPackSet(set, () => {
      const key = "qto.boundary.rated_length";
      const start = boundedRoom();
      const rated = edit(start, { t: typeRecord("t", "Partition", { values: { "qto.unit_mass": 100, "zztest.hours": 1 } }) });
      expect(total(rated, key)).toBeCloseTo(3.048);
      const deltas = quantityDeltasBetween(start, rated, ["t"], { all: true });
      expect(deltas.find((d) => d.measure === key)?.delta).toBeCloseTo(3.048);
      expect(total(edit(rated, { t: wallType(100) }), key)).toBe(0);
    });
  });

  it("when a door is added to a wall that bounds a space", () => {
    const start = boundedRoom();
    const after = edit(start, { d: openingRecord("d", "w1", "door", 3 * FT, 7 * FT) });
    expect(total(after, "qto.boundary.door_count")).toBe(1);
    expect(lines(after)).toEqual(lines({ ...after }));
  });

  it("over 150 random edits to shared and ordinary records, where each comparison also equals the difference in totals", () => {
    const next = rng(17);
    const pick = (n: number) => Math.floor(next() * n);
    let now: Elements = modelOf([level("L0", 0), level("L1", 4000), wallType(100), typeRecord("t2", "Other"), room("r0", 5), spaceOf("s0", "r0", "r1"), column("c0", "L0"), wall("w0")]).elements;
    for (let i = 0; i < 150; i++) {
      const n = pick(4);
      const make: readonly (() => [string, BimElement])[] = [
        () => ["t", wallType(pick(5) * 50, `W${pick(3)}`)],
        () => [`r${n}`, room(`r${n}`, 1 + pick(30))],
        () => [`s${n}`, spaceOf(`s${n}`, `r${pick(4)}`, `r${pick(4)}`)],
        () => [`L${n}`, level(`L${n}`, n * 4000 + pick(500))],
        () => [`c${n}`, column(`c${n}`, `L${pick(4)}`)],
        () => [`w${n}`, wall(`w${n}`, { typeId: asElementId(next() < 0.5 ? "t" : "t2") })],
        () => [`d${n}`, openingRecord(`d${n}`, `w${pick(4)}`, "door", 3 * FT, (5 + pick(3)) * FT)],
      ];
      const [id, el] = (make[pick(make.length)] as () => [string, BimElement])();
      const after = edit(now, { [id]: now[id] && id !== "t" && next() < 0.3 ? null : el });
      expect(lines(after)).toEqual(lines({ ...after }));
      const moved = quantityDeltasBetween(now, after, [id], { all: true });
      for (const measure of ["qto.length", "qto.area", "qto.mass", "qto.count"]) {
        const delta = moved.reduce((sum, d) => (d.measure === measure ? sum + d.delta : sum), 0);
        expect(delta).toBeCloseTo(total(after, measure) - total(now, measure), 6);
      }
      now = after;
    }
  });
});

describe("a comparison read from history equals one over the full models", () => {
  const base = modelOf([level("L1", 0), level("L2", 4000), wallType(100), typeRecord("t2", "Other"), wall("w1"), wall("w2"), openingRecord("d", "w2", "door", 3 * FT, 7 * FT), room("r1", 10), room("r2", 5), spaceOf("s", "r1", "r2"), column("c", "L1")]);
  const steps: readonly Step[] = [
    { written: [wallType(200, "W2")] },
    { written: [room("r1", 20)] },
    { written: [level("L2", 5000)] },
    { written: [wall("w2", { typeId: asElementId("t2") })] },
    { written: [level("L15", 2000)] },
    { removedIds: ["r2"] },
    { removedIds: ["w1", "L2"] },
    { written: [wallType(50, "W1"), wall("w3")] },
  ];
  const { head, snapshots, changesets } = historyOf(base, steps);
  const headNow = freezeElements(head.elements);

  it("for every range, reading only the ids that changed since its start", async () => {
    for (let from = 0; from <= steps.length; from++) {
      for (let to = from; to <= steps.length; to++) {
        const ids = changedBetween(changesets, from, to);
        const asked = new Set<string>();
        const reads = await readForQuantityDelta(
          ids,
          async (end, want) => {
            for (const id of want) asked.add(id);
            return stateAt(head, end === "from" ? from : to, changesets, want.map(asElementId));
          },
          { headNow, laterChanged: changedBetween(changesets, to, head.revision) },
        );
        const deltas = quantityDeltaFromReads(reads, ids, { all: true });
        const full = quantityDeltasBetween(snapshots[from]?.elements ?? {}, snapshots[to]?.elements ?? {}, ids, { all: true });
        expect(rows(deltas)).toEqual(rows(full));
        expect(deltaDigest(deltas)).toBe(deltaDigest(full));
        const since = new Set<string>(changedBetween(changesets, from, head.revision));
        expect([...asked].filter((id) => !since.has(id))).toEqual([]);
      }
    }
  });
});
