/** @jest-environment node */
// `sameCanonicalJson` has to give the answer the two texts give, for every value: the texts are the reference here.
import { canonicalJson, sameCanonicalJson } from "../src";

const texts = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const shared = { at: [1, { z: Number.NaN }] };
const ownProto = JSON.parse('{"__proto__":{}}') as unknown;
const hidden = Object.defineProperty({ b: 1 }, "a", { value: 1, enumerable: false });

/** Every value is compared with every other, so each row only has to be listed once. */
const values: readonly unknown[] = [
  undefined, null, true, false, "", "null", "0", "a", "\ud800", "\udc00", "é", "e\u0301",
  0, -0, 1, 0.1 + 0.2, 0.3, Number.NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER,
  {}, { a: undefined }, { a: null }, { a: Number.NaN }, { a: 0 }, { a: -0 }, { a: 1 }, { b: 1 }, { a: undefined, b: 1 }, hidden,
  { a: 1, b: 2 }, { b: 2, a: 1 }, { a: 2, b: 1 }, { 10: 1, 9: 2, x: 3 }, { x: 3, 9: 2, 10: 1 }, { "9": 2, x: 3 },
  { a: { c: 1, b: [{ y: 1, x: 2 }] } }, { a: { b: [{ x: 2, y: 1 }], c: 1 } }, { a: { b: [{ x: 2, y: 1 }], c: 1, d: undefined } }, { a: { b: [{ x: 2, y: 2 }], c: 1 } },
  [], [undefined], [null], [Number.NaN], [0], [-0], [1, 2], [2, 1], [1, 2, undefined], [1, 2, null], new Array(1), new Array(2), [[]], [[], []], [[1], [2]], [[1, 2]], [{}], [{ a: undefined }],
  { 0: 1, 1: 2 }, { length: 0 }, ownProto, { constructor: {} }, { toString: 1 }, Object.create(null), Object.assign(Object.create(null) as object, { a: 1 }), Object.create({ a: 1 }),
  new Date(0), new Date(1), new Map([[1, 2]]), new Set([1]), new Uint8Array([1, 2]), () => 1, { a: () => 1 }, [() => 1], Symbol("s"), { a: Symbol("s") }, [Symbol("s")], { [Symbol("s")]: 1 },
  shared, { at: shared.at }, [shared, shared], [shared, { at: [1, { z: null }] }],
];

it("gives the answer the two texts give, for every pair of odd values", () => {
  const wrong: string[] = [];
  let same = 0;
  for (const [i, a] of values.entries()) for (const [j, b] of values.entries()) {
    if (sameCanonicalJson(a, b) !== texts(a, b)) wrong.push(`${i} and ${j}: ${String(canonicalJson(a))} | ${String(canonicalJson(b))}`);
    else if (i !== j && texts(a, b)) same++;
  }
  expect(wrong).toEqual([]);
  expect(same).toBeGreaterThan(50);
});

it("keeps what the text hides: a value JSON writes as null or leaves out is no difference", () => {
  for (const [a, b] of [[{ a: undefined }, {}], [{ a: Number.NaN }, { a: null }], [{ a: Infinity }, { a: -Infinity }], [{ a: -0 }, { a: 0 }], [[undefined], [null]], [{ a: new Date(0) }, { a: new Date(1) }]]) {
    expect([texts(a, b), sameCanonicalJson(a, b)]).toEqual([true, true]);
  }
  expect([texts([1, undefined], [1]), sameCanonicalJson([1, undefined], [1])]).toEqual([false, false]);
  expect([texts({ a: null }, {}), sameCanonicalJson({ a: null }, {})]).toEqual([false, false]);
});

it("gives the answer the two texts give, for 20,000 made-up nested pairs", () => {
  let seed = 20_260;
  const pick = (n: number) => (seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0) % 65_521 % n;
  const leaves = [undefined, null, 0, -0, 1, Number.NaN, "", "1", true, false];
  const made = (depth: number): unknown => {
    const kind = depth === 0 ? 0 : pick(3);
    if (kind === 0) return leaves[pick(leaves.length)];
    if (kind === 1) return Array.from({ length: pick(4) }, () => made(depth - 1));
    return Object.fromEntries(Array.from({ length: pick(4) }, () => ["abc2"[pick(4)], made(depth - 1)]));
  };
  /** The same value with its keys turned round and, now and then, one leaf changed. */
  const copied = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(copied);
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, copied(v)]));
    return pick(12) === 0 ? leaves[pick(leaves.length)] : value;
  };
  const counts = { same: 0, different: 0, wrong: 0 };
  for (let i = 0; i < 20_000; i++) {
    const a = made(3);
    const b = i % 4 === 0 ? made(3) : copied(a);
    const expected = texts(a, b);
    counts[expected ? "same" : "different"]++;
    if (sameCanonicalJson(a, b) !== expected) counts.wrong++;
  }
  expect(counts.wrong).toBe(0);
  expect(Math.min(counts.same, counts.different)).toBeGreaterThan(3_000);
});
