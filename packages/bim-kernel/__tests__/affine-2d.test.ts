import { affineDeterminant2D, applyAffineVector2D, invertAffine2D, applyAffine2D, applyReferenceTransform, composeAffine2D, invertReferenceTransform } from "../src";

it("composes local frames without losing a rotated axis under unequal or mirrored scale", () => {
  const outer = { a: -3, b: 0, c: 0, d: 2, tx: 70, ty: -11 };
  const inner = { a: 0.6, b: -0.8, c: 0.8, d: 0.6, tx: 10, ty: 55 };
  const map = composeAffine2D(outer, inner);
  for (const p of [{ x: 0, y: 0 }, { x: -3, y: 2 }, { x: 101, y: 17 }]) {
    const a = applyAffine2D(outer, applyAffine2D(inner, p));
    const b = applyReferenceTransform(map, p);
    expect(b.x).toBeCloseTo(a.x, 9);
    expect(b.y).toBeCloseTo(a.y, 9);
    const back = applyAffine2D(invertReferenceTransform(map), b);
    expect(back.x).toBeCloseTo(p.x, 9);
    expect(back.y).toBeCloseTo(p.y, 9);
  }
});

it("maps directions independently of translation and keeps signed area under shear", () => {
  const m = { a: -3, b: 2, c: 1, d: 2, tx: 1e9, ty: -1e9 };
  const v = applyAffineVector2D(m, { x: 2, y: 1 });
  expect(v).toEqual({ x: -4, y: 4 });
  expect(affineDeterminant2D(m)).toBe(-8);
  expect(applyAffineVector2D(invertAffine2D(m), v)).toEqual({ x: 2, y: 1 });
  expect(invertReferenceTransform).toBe(invertAffine2D);
  expect(() => invertAffine2D({ ...m, a: 1 })).toThrow(/singular/);
});
