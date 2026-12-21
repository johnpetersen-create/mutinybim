/** @jest-environment node */
import { routes, units } from "../src";

describe("the same catalog check in scripts and import", () => {
  const half = routes.pipe(units.in(0.5), "copper");
  const drawn = units.mm(12.7);

  it("distinguishes an actual smaller outside diameter from an ambiguous schematic half inch", () => {
    expect(routes.reviewPipeBody(routes.pipe(units.in(0.375), "copper"), drawn)?.status).toBe("matches");
    const review = routes.reviewPipeBody(half, drawn);
    expect(review).toMatchObject({ product: "Copper tube, type L", status: "review_required" });
    expect(review?.outsideMm).toBeCloseTo(15.875);
    expect(review?.clearanceLossMm).toBeCloseTo(1.5875);
    expect(routes.reviewPipeBody(half, units.in(0.625))?.status).toBe("matches");
    expect(routes.reviewPipeBody(half, units.mm(12.8))?.status).toBe("review_required");
    expect(routes.reviewPipeBody(half, units.mm(12.801))?.status).toBe("incompatible");
    expect(half).toEqual(routes.pipe(units.in(0.5), "copper"));
  });

  it("checks the same PVC body as IFC import without allowing a schematic override", () => {
    const sweep = units.mm(48.26);
    expect(routes.reviewPipeBody(routes.pipe(units.in(1.5), "pvc"), sweep)?.status).toBe("matches");
    expect(routes.reviewPipeBody(routes.pipe(units.in(2), "pvc"), sweep)?.status).toBe("incompatible");
  });

  it("requires a known product and lets its catalog govern review", () => {
    if (half.shape !== "pipe") throw new Error("Expected pipe");
    expect(routes.reviewPipeBody({ ...half, spec: "type_m" }, drawn)?.product).toBe("Copper tube, type M");
    expect(routes.reviewPipeBody({ ...half, materialId: "unknown.copper" }, drawn)).toBeNull();
    expect(routes.reviewPipeBody({ ...half, spec: "unknown.product" }, drawn)).toBeNull();
    expect(routes.reviewPipeBody(routes.pipe(units.in(2), "pvc"), units.in(2))?.status).toBe("incompatible");
    expect(routes.reviewPipeBody(routes.round(drawn), drawn)).toBeNull();
    expect(routes.reviewPipeBody(half, units.mm(0))).toBeNull();
  });
});
