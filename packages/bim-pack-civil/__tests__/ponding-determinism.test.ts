/** @jest-environment node */
import { analyzePonding, type PondingInput } from "../src/ponding";

function twoSpills(west: number, reversePoints: boolean, reverseFaces: boolean): PondingInput {
  const points = [], faces = [];
  for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
    const i = y * 3 + x;
    points.push({ x: x * 1000, y: y * 1000, z: i === 4 ? 0 : i === 3 ? west : i === 5 ? 100 : 600 });
    if (x < 2 && y < 2) faces.push({ a: i, b: i + 1, c: i + 4 }, { a: i, b: i + 4, c: i + 3 });
  }
  if (reversePoints) {
    points.reverse();
    for (const f of faces) { f.a = 8 - f.a; f.b = 8 - f.b; f.c = 8 - f.c; }
  }
  if (reverseFaces) faces.reverse();
  return { points, faces };
}

describe("deterministic ponding witnesses", () => {
  it.each([99, 100, 101])("retains the exact outlet and saddle for west rim %i across reorderings", west => {
    for (const reversePoints of [false, true]) for (const reverseFaces of [false, true]) {
      const r = analyzePonding(twoSpills(west, reversePoints, reverseFaces));
      expect(r.status).toBe("ok");
      expect(r.pockets).toHaveLength(1);
      const p = r.pockets[0]!;
      const x = west <= 100 ? 0 : 2000, z = Math.min(west, 100);
      expect(p.spill).toMatchObject({ kind: "edge", id: `edge:${x},1000`, x, y: 1000, z });
      expect(p.spillPoint).toEqual({ x, y: 1000, z });
      expect(p.depthMm).toBe(z);
      expect(p.classification).toBe("ponding");
      if (west === 100) {
        expect(p.areaMm2).toBeCloseTo(361111.111111111, 5);
        expect(p.volumeMm3).toBeCloseTo(12037037.037037034, 5);
      }
    }
  });
  it("does not round a one-ULP difference into a tie", () => {
    const bits = new DataView(new ArrayBuffer(8));
    bits.setFloat64(0, 100);
    const h = bits.getBigUint64(0);
    for (const delta of [-1n, 1n]) {
      bits.setBigUint64(0, h + delta);
      const west = bits.getFloat64(0);
      const p = analyzePonding(twoSpills(west, false, true)).pockets[0]!;
      expect(p.spill.x).toBe(delta < 0n ? 0 : 2000);
      expect(p.depthMm).toBe(Math.min(west, 100));
    }
  });
  it("uses a stable inlet identity at one vertex and preserves unknown-rim honesty", () => {
    const input = twoSpills(300, false, false);
    const inlets = [{ id: "Z", x: 1000, y: 1000, rimMm: 50 }, { id: "A", x: 1000, y: 1000, rimMm: 50 }];
    for (const order of [inlets, [...inlets].reverse()]) {
      const p = analyzePonding({ ...input, inlets: order }).pockets[0]!;
      expect(p.spill).toMatchObject({ kind: "inlet", id: "A", z: 50 });
      expect(p.spillPoint).toEqual({ x: 1000, y: 1000, z: 50 });
      expect(p.depthMm).toBe(50);
      const unknown = analyzePonding({ ...input, inlets: [...order, { id: "unknown", x: 1000, y: 1000, rimMm: null }] });
      expect(unknown.pockets[0]).toMatchObject({ classification: "not-proven", depthMm: 50 });
    }
  });
});

// Fully containing design outlines are evidence; the legacy basinId represents
// the first supplied match, not exclusive ownership or a second storage credit.
describe("declared basin coverage evidence", () => {
  const box = (id: string, l: number, b: number, r: number, t: number) => ({
    id, outline: [{ x: l, y: b }, { x: r, y: b }, { x: r, y: t }, { x: l, y: t }],
  });
  const small = box("rain-garden", 1950, 350, 3650, 1650);
  const big = box("landscape-zone", 1800, 100, 3900, 1900);
  const partial = box("short", 2001, 350, 3650, 1650);
  function inspect(basins: PondingInput["basins"], rimMm: number | null = 0, reverse = false) {
    const points = [200,200,200,200,200,200,0,100,0,200,200,200,200,200,200]
      .map((z, i) => ({ x: i % 5 * 1000, y: Math.floor(i / 5) * 1000, z }));
    const ring = [-6, -5, -4, 1, 6, 5, 4, -1];
    const faces = [6, 8].flatMap(a => ring.map((b, i) => ({ a, b: a + b, c: a + ring[(i + 1) % 8]! })));
    const result = analyzePonding({ points, faces: reverse ? faces.reverse().map(({ a, b, c }) => ({ a, b: c, c: b })) : faces,
      inlets: [{ id: "A", x: 1000, y: 1000, rimMm }], basins: basins ?? [] });
    expect(result.status).toBe("ok");
    expect(result.pockets).toHaveLength(1);
    // The unknown inlet can change the potential spill and therefore the
    // unproven capacity. Only the known-rim case has this exact volume.
    if (rimMm !== null) {
      expect(result.pockets[0]!.areaMm2).toBeCloseTo(1250000, 5);
      expect(result.pockets[0]!.volumeMm3).toBeCloseTo(125000000 / 3, 5);
    }
    return result.pockets[0]!;
  }
  it("lists all covering IDs in stable order, preserving the legacy representative", () => {
    for (const reverse of [false, true]) for (const order of [[small, big], [big, small]]) {
      expect(inspect(order, 0, reverse)).toMatchObject({ classification: "intended-basin", basinId: order[0]!.id,
        coveringBasinIds: ["landscape-zone", "rain-garden"] });
    }
  });
  it("identifies a single complete outline without adding a partial match", () => {
    expect(inspect([partial, small])).toMatchObject({ classification: "intended-basin", basinId: small.id,
      coveringBasinIds: [small.id] });
    expect(inspect([partial]).classification).toBe("ponding");
    expect(inspect([partial]).coveringBasinIds).toBeUndefined();
  });
  it("does not mistake the union of two partial outlines for one intended basin", () => {
    const first = box("left", 1950, 350, 3000, 1650), second = box("right", 3000, 350, 3650, 1650);
    const p = inspect([first, second]);
    expect(p.classification).toBe("ponding");
    expect(p.basinId).toBeUndefined();
    expect(p.coveringBasinIds).toBeUndefined();
  });
  it("does not grant intent when the rim is missing, even with full cover", () => {
    const site = box("whole-site", -1, -1, 4001, 2001);
    const p = inspect([site], null);
    expect(p.classification).toBe("not-proven");
    expect(p.basinId).toBeUndefined();
    expect(p.coveringBasinIds).toBeUndefined();
  });
  it("does not count a repeated covering ID as a second physical storage owner", () => {
    expect(inspect([small, { ...big, id: small.id }])).toMatchObject({ classification: "intended-basin", basinId: small.id,
      coveringBasinIds: [small.id] });
  });
});
