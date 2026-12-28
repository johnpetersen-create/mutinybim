// SPDX-License-Identifier: Apache-2.0
import { asElementId, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { qty, to } from "@permitzip/bim-units";
import {
  bucketHaulSummary, bucketReceipts, CIVIL_GRADING_SURFACES_READ, cutFillBetween, decodeGradingRecord,
  gradingSurfaceQuery, gradingSurfaceRecord, readSavedBucketCuts, replayBucketCuts,
} from "../src";
import { commit, syntheticSiteModel } from "./fixtures/synthetic-site";

// z = 10,000 + 0.05x + 0.025y mm. The first two bites overlap, two tips
// sit on the shared diagonal, and the fourth rim touches the west boundary.
const landXml = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
<Surface name="Pad"><Definition surfType="TIN"><Pnts>
<P id="1">0 0 10</P><P id="2">0 60 13</P><P id="3">60 60 14.5</P><P id="4">60 0 11.5</P>
</Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface></Surfaces></LandXML>`;
const site = commit(syntheticSiteModel("bucket-replay"), { type: "civil.import_landxml_surfaces", landXml, roles: { Pad: "proposed" } });
const surfaceId = asElementId("gs-pad");
const ground = (model: ModelState) => model.elements[surfaceId]!;
const original = ground(site);
const rows = (model: ModelState) => bucketReceipts(ground(model))!;
const replace = (model: ModelState, record: BimElement): ModelState => ({ ...model, elements: { ...model.elements, [surfaceId]: record } });
type Centre = readonly [number, number];
const centres: readonly Centre[] = [
  [10000, 10000], [10500, 10400], [34000, 34000], [1000, 42000],
  [18000, 14000], [28000, 8000], [42000, 13000], [49000, 25000],
  [18000, 32000], [24000, 42000], [45000, 46000], [52000, 57000],
];
const bite = (model: ModelState, [eastMm, northMm]: Centre) => ({
  type: "civil.bucket_cut", surfaceId, expectedVersion: ground(model).version, label: "Pad",
  eastMm, northMm, widthMm: 2000, lengthMm: 3000, depthMm: 500,
  haul: { swellLow: 1.1, swellHigh: 1.35, bankKgPerM3: 1600, bodyM3: 5, payloadKg: 9000 },
});
const dig = (model: ModelState, at: Centre) => commit(model, bite(model, at));

function rebuilt(record: BimElement, saved: unknown) {
  const result = replayBucketCuts(record, saved);
  if (!result.ok) throw new Error(result.reason);
  return result.surface;
}

// One 2 × 3 × 0.5 m pyramid holds 1 m³. Check heights against the
// independent plane minus each taper and against the actual committed TIN.
function compare(model: ModelState, saved: unknown, at: readonly Centre[], base = original, dx = 0, dy = 0) {
  const result = rebuilt(base, saved);
  const record = Object.assign({}, gradingSurfaceRecord(surfaceId, result), { bucketReceipts: saved });
  const replay = gradingSurfaceQuery(record)!, stored = gradingSurfaceQuery(ground(model))!;
  let worst = 0;
  function sample(x: number, y: number) {
    const actual = replay.elevationAt(x, y), committed = stored.elevationAt(x, y);
    if (actual === null || committed === null) throw new Error(`Missing ground at ${x}, ${y}`);
    let expected = 10000 + 0.05 * (x - dx) + 0.025 * (y - dy);
    for (const [east, north] of at) {
      expected -= 500 * Math.max(0, 1 - Math.max(Math.abs(x - east) / 1000, Math.abs(y - north) / 1500));
    }
    worst = Math.max(worst, Math.abs(actual - expected), Math.abs(committed - expected), Math.abs(actual - committed));
  }
  const step = at.length === 12 ? 600 : 3000;
  for (let i = step / 2; i < 60000; i += step) {
    for (let j = step / 2; j < 60000; j += step) sample(dx + i, dy + j);
  }
  for (const [x, y] of at) {
    for (const xOff of [-1000, -999.99, -500, 0, 0.01, 500, 999.99, 1000, 1000.01]) {
      for (const yOff of [-1500, -750, 0, 750, 1500]) sample(x + xOff, y + yOff);
    }
  }
  expect(worst).toBeLessThan(0.01);
  const before = decodeGradingRecord(base);
  if (!before.ok) throw new Error(before.reason);
  const volume = cutFillBetween(before.surface, result);
  expect(Math.abs(to(volume.cut, "m3") - at.length)).toBeLessThan(1e-6);
  expect(to(volume.fill, "m3")).toBeLessThan(1e-6);
}

test("twelve saved cuts rebuild on a 10,000 point grid, including a reopened prefix and empty history", () => {
  const first = centres.slice(0, 6).reduce(dig, site);
  const saved = centres.slice(6).reduce(dig, first);
  const receipts = rows(saved);
  expect(receipts.slice(0, 6)).toEqual(rows(first));
  expect(receipts.map(row => row.bankM3)).toEqual(Array(12).fill(1));
  expect(new Set(receipts.map(row => row.replay?.id)).size).toBe(12);
  const reopened: unknown = JSON.parse(JSON.stringify(receipts.toReversed()));
  const snapshot = JSON.stringify({ original, reopened });
  compare(saved, reopened, centres);
  expect(JSON.stringify({ original, reopened })).toEqual(snapshot);
  compare(first, receipts.slice(0, 6), centres.slice(0, 6));
  compare(site, [], []);
});

test("reordered receipts require the original version and a visible saved surface", () => {
  const saved = centres.slice(0, 2).reduce(dig, site);
  const reversed = rows(saved).toReversed();
  expect(replayBucketCuts(original, reversed).ok).toBe(true);
  const different = { ...original, version: original.version + 1 };
  expect(replayBucketCuts(different, reversed)).toMatchObject({ ok: false, reason: expect.stringContaining("version") });
  expect(readSavedBucketCuts(saved, different)).toHaveProperty("refused");
  expect(readSavedBucketCuts({ ...saved, elements: {} }, original)).toHaveProperty("refused");
  expect(readSavedBucketCuts(saved, original)).toMatchObject({ surfaceId, linearUnit: "m" });
});

function orders(items: number[]): number[][] {
  if (!items.length) return [[]];
  return items.flatMap(i => orders(items.filter(j => j !== i)).map(rest => [i, ...rest]));
}

test("all 24 command orders and all 24 permutations of a saved history agree by height and volume", () => {
  const first = centres.slice(0, 4);
  const saved = rows(first.reduce(dig, site));
  const permutations = orders([0, 1, 2, 3]);
  expect(permutations).toHaveLength(24);
  for (const order of permutations) {
    const model = order.map(i => first[i]!).reduce(dig, site);
    compare(model, Object.freeze(order.map(i => saved[i]!)), first);
    compare(model, rows(model), first);
  }
});

test("identical bites in a batch have distinct, repeatable ids and stale ground still refuses", () => {
  const command = bite(site, centres[0]!);
  const batch = { type: "batch_edits", commands: [command, command] };
  const model = commit(site, batch);
  const saved = rows(model);
  expect(rows(commit(site, batch))).toEqual(saved);
  expect(saved[0]?.replay).toMatchObject({ version: 1, eastMm: 10000, northMm: 10000, widthMm: 2000, lengthMm: 3000, depthMm: 500 });
  expect(saved[0]?.replay?.id).not.toBe(saved[1]?.replay?.id);
  expect(saved[0]?.replay?.id).not.toBe(rows(dig(site, centres[2]!))[0]?.replay?.id);
  compare(model, saved, [centres[0]!, centres[0]!]);
  expect(() => commit(model, command)).toThrow(/Ground changed/);
});

for (const linearUnit of ["ft", "m", "mm"] as const) {
  test(`replays 0.01 mm offsets at large signed coordinates in ${linearUnit}`, () => {
    const dx = -700000000, dy = 9900000000;
    const base = rebuilt(original, []);
    const points = base.points.map(p => ({
      ...p, easting: qty("length", dx + to(p.easting, "mm"), "mm"), northing: qty("length", dy + to(p.northing, "mm"), "mm"),
    }));
    const record = gradingSurfaceRecord(surfaceId, { ...base, linearUnit, points });
    const offsets: Centre[] = [[dx + 14000, dy + 22000], [dx + 14000.01, dy + 22000]];
    const saved = offsets.reduce(dig, replace(site, record));
    compare(saved, rows(saved).toReversed(), offsets, record, dx, dy);
  });
}

test("legacy haul and extensions survive append, but no part of a mixed ledger is replayed", () => {
  const first = dig(site, centres[0]!);
  const { replay, ...old } = rows(first)[0]!;
  const legacy = { ...old, future: 42, haul: { ...old.haul, fleet: "B" } };
  const earlier = replace(first, Object.assign({}, ground(first), { bucketReceipts: [legacy] }));
  const next = dig(earlier, centres[1]!);
  expect(rows(next)[0]).toEqual(legacy);
  expect(bucketHaulSummary(ground(next))).toMatchObject([{ bites: 2, bankM3: 2, massKg: 3200 }]);
  expect(CIVIL_GRADING_SURFACES_READ.run(next, {}, WHOLE_MODEL_READ_SCOPE)).toMatchObject({
    problems: [], surfaces: [{ replayWarning: expect.stringContaining("can't be replayed"), haul: [{ bites: 2 }] }],
  });
  for (const history of [[legacy], rows(next).toReversed()]) {
    expect(replayBucketCuts(original, history)).toEqual({ ok: false, legacy: true, reason: expect.stringContaining("can't be replayed") });
  }
  const newer = { ...old, replay: { ...replay, extra: "retained" } };
  const appended = dig(replace(first, Object.assign({}, ground(first), { bucketReceipts: [newer] })), centres[1]!);
  expect(rows(appended)[0]).toEqual(newer);
});

test("rejects incomplete, conflicting or misplaced histories without partial ground", () => {
  const saved = centres.slice(0, 3).reduce(dig, site);
  const [a, b, c] = rows(saved);
  const deeper = rows(commit(site, { ...bite(site, centres[0]!), depthMm: 1000 }))[0]!;
  const denied = (record: object, history: unknown) => {
    expect(replayBucketCuts(record, history)).toEqual({ ok: false, legacy: false, reason: expect.any(String) });
  };
  for (const history of [null, {}, [a, a], [a, c], [a, b, null], Array(2001).fill(a), [{ ...deeper, replay: a!.replay }]]) {
    denied(original, history);
  }
  for (const patch of [{ version: 2 }, { id: "" }, { id: "other" }, { northMm: 20000 }, { eastMm: undefined }, { lengthMm: 0 }, { depthMm: NaN }]) {
    const broken = { ...b, replay: { ...b!.replay, ...patch } };
    denied(original, [a, broken]);
    expect(bucketReceipts({ bucketReceipts: [broken] })).toBeNull();
  }
  denied({ ...original, id: "another-pad" }, [a]);
  denied(ground(saved), [a]);
  const base = rebuilt(original, []);
  const small = gradingSurfaceRecord(surfaceId, { ...base, points: base.points.map(p => ({ ...p, easting: qty("length", to(p.easting, "m") / 2, "m") })) });
  denied({ ...small, version: original.version }, [a, b, c]);
});

test("a missing or duplicate intermediate cut stops both the haul read and the next edit", () => {
  const model = centres.slice(0, 4).reduce(dig, site);
  const [a, b, c, d] = rows(model);
  for (const bucketReceipts of [[a, c, d], [a, b, b, c, d], Array(1999).fill(a)]) {
    const broken = replace(model, Object.assign({}, ground(model), { bucketReceipts }));
    const read = CIVIL_GRADING_SURFACES_READ.run(broken, {}, WHOLE_MODEL_READ_SCOPE);
    expect(read).toMatchObject({ problems: [expect.stringContaining("can't be read")] });
    expect(bucketHaulSummary(ground(broken))).toBeNull();
    expect(() => dig(broken, centres[4]!)).toThrow(/can't be read/);
  }
  const reordered = replace(model, Object.assign({}, ground(model), { bucketReceipts: rows(model).toReversed() }));
  const appended = dig(reordered, centres[4]!);
  compare(appended, rows(appended), centres.slice(0, 5));
});

test("a finite survey coordinate that overflows in millimetres refuses replay and editing", () => {
  const base = rebuilt(original, []);
  const points = base.points.map((p, i) => i ? p : { ...p, easting: qty("length", 1e306, "m") });
  const huge = { ...gradingSurfaceRecord(surfaceId, { ...base, points }), version: original.version };
  const saved = rows(dig(site, centres[0]!));
  expect(replayBucketCuts(huge, saved)).toEqual({ ok: false, legacy: false, reason: expect.stringContaining("millimetres") });
  expect(() => dig(replace(site, huge), centres[0]!)).toThrow(/millimetres/);
});
