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
