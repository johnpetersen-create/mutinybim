/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { measure } from "@permitzip/bim-units";
import { measuredValue, repeatingAssemblyTakeoff } from "../src";
import { ceilingRecord, commit, levelRecord, modelOf, rect, wallRecord } from "./q7-fixtures";

const mm = (n: number) => measure("length", n, "mm");
const m = (n: number) => measure("length", n, "m");
const face = { soffit: ceilingRecord("soffit", rect(0, 0, 2000, 3000)) };
const pattern = { across: "x", width: mm(60), pitch: mm(100), convention: "full_modules", stockLength: m(3), allowancePct: 10 } as const;

describe("repeating assembly takeoff (#2403)", () => {
  it("keeps the measured face separate from installed length, allowance and whole stock", () => {
    // Twenty 100 mm modules, each with one 3 m run. Two spare runs add 6 m.
    expect(repeatingAssemblyTakeoff(face, "soffit", pattern)).toEqual({
      faceId: "soffit", faceArea: measure("area", 6, "m2"), pattern, status: "assessed",
      count: 20, installedLength: m(60), allowanceLength: m(6), requiredLength: m(66), stockPieces: 22, buyLength: m(66),
    });
    // Sixteen 125 mm modules need 17.6 runs after waste. Buy 18 whole pieces.
    expect(repeatingAssemblyTakeoff(face, "soffit", { ...pattern, pitch: mm(125) })).toMatchObject({
      faceArea: measure("area", 6, "m2"), count: 16, installedLength: m(48), allowanceLength: m(4.8),
      requiredLength: m(52.8), stockPieces: 18, buyLength: m(54),
    });
    expect(measuredValue(face, "soffit", "qto.area")).toBe(6);
    expect(measuredValue(face, "soffit", "qto.count")).toBe(1);
  });

  it.each([
    { pitch: undefined }, { convention: undefined }, { pitch: mm(0) }, { pitch: mm(50) },
    { width: mm(0) }, { width: mm(-1) }, { width: mm(101) }, { allowancePct: Infinity },
    { pitch: mm(120) }, { stockLength: m(2) }, { allowancePct: -1 }, { allowancePct: NaN },
  ])("withholds the buy quantity for an incomplete or unsupported pattern %p", (change) => {
    const result = repeatingAssemblyTakeoff(face, "soffit", { ...pattern, ...change });
    expect(result).toMatchObject({ status: "not_assessed", faceArea: measure("area", 6, "m2"), reason: expect.any(String) });
    expect(result).not.toHaveProperty("stockPieces");
  });

  it("orders exactly 33 additional pieces for 8.8% of 375 and rounds genuine fractions up", () => {
    const long = ceilingRecord("long", rect(0, 0, 37500, 3000));
    const order = (allowancePct: number) => repeatingAssemblyTakeoff({ long }, "long", { ...pattern, allowancePct });
    expect(order(8.8)).toMatchObject({
      count: 375, installedLength: m(1125), allowanceLength: m(99), requiredLength: m(1224),
      stockPieces: 408, buyLength: m(1224),
    });
    expect(order(8.8001)).toMatchObject({ stockPieces: 409 });
    expect(order(0.001)).toMatchObject({ stockPieces: 376 });
  });

  it("accepts equal widths and pitches across units but rejects overlapping members", () => {
    const panel = ceilingRecord("panel", rect(0, 0, 700, 3000));
    const order = (width: number) => repeatingAssemblyTakeoff({ panel }, "panel", {
      ...pattern, width: mm(width), pitch: measure("length", 0.7, "cm"),
    });
    expect(order(7)).toMatchObject({ count: 100, stockPieces: 110 });
    expect(order(7.001).status).toBe("not_assessed");
  });

  it("withholds an overflowed allowance instead of constructing a non-finite measure", () => {
    const huge = ceilingRecord("huge", rect(0, 0, 1, 1e307));
    expect(repeatingAssemblyTakeoff({ huge }, "huge", {
      ...pattern, width: mm(0.5), pitch: mm(1), stockLength: m(1e304), allowancePct: 20000,
    }).status).toBe("not_assessed");
  });

  it.each([
    { form: "open_to_structure" as const },
    { role: "open_to_structure" },
    { slope: { directionDeg: 0, pitch: 0.1 } },
    { slope: { directionDeg: 0, pitch: 1e-9 } },
  ])("excludes exposed and sloping ceilings %p", (change) => {
    const { soffit } = face;
    if (soffit.kind !== "ceiling") throw new Error("Expected a ceiling fixture.");
    const result = repeatingAssemblyTakeoff({ soffit: { ...soffit, ...change } }, "soffit", pattern);
    expect(result.status).toBe("not_assessed");
  });

  it("requires a rectangular face aligned to the declared axes", () => {
    const elements = {
      wall: wallRecord("wall", { x: 0, y: 0 }, { x: 2000, y: 0 }),
      rotated: ceilingRecord("rotated", [{ x: 0, y: 1500 }, { x: 1500, y: 0 }, { x: 3000, y: 1500 }, { x: 1500, y: 3000 }]),
      corner: ceilingRecord("corner", [
        { x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 1500 },
        { x: 1000, y: 1500 }, { x: 1000, y: 3000 }, { x: 0, y: 3000 },
      ]),
    };
    for (const id of ["wall", "missing", "rotated", "corner"]) {
      expect(repeatingAssemblyTakeoff(elements, id, pattern).status).toBe("not_assessed");
    }
  });

  it("keeps whole modules and full runs when the same face moves away from the origin", () => {
    // Subtracting these fractional coordinates loses precision across a power of two.
    const shifted = (dx: number, dy: number) => ceilingRecord("shifted", rect(32700.2, 65000.01, 34700.2 + dx, 68000.01 + dy));
    const order = (dx: number, dy: number) => repeatingAssemblyTakeoff({ shifted: shifted(dx, dy) }, "shifted", pattern);
    expect(order(0, 0)).toMatchObject({ status: "assessed", count: 20, stockPieces: 22, buyLength: m(66) });
    expect(order(0.001, 0).status).toBe("not_assessed");
    expect(order(0, -0.001).status).toBe("not_assessed");
  });

  it("uses the declared axis and allows zero waste", () => {
    expect(repeatingAssemblyTakeoff(face, "soffit", { ...pattern, across: "y", stockLength: m(2), allowancePct: 0 }))
      .toMatchObject({ count: 30, stockPieces: 30, buyLength: m(60) });
  });

  it("also measures a floor pattern without changing the slab takeoff", () => {
    const { elements } = commit(modelOf([levelRecord()]), {
      type: "create_element", elementId: "floor", kind: "slab", levelId: "lvl-1",
      placement: { kind: "area", outline: rect(0, 0, 2000, 3000) }, size: { thicknessMm: 200 },
    });
    expect(repeatingAssemblyTakeoff(elements, "floor", { ...pattern, width: mm(80), pitch: mm(200) }))
      .toMatchObject({ count: 10, stockPieces: 11, buyLength: m(33) });
    expect(measuredValue(elements, "floor", "qto.area")).toBe(6);
  });

  it.each([
    { slope: { directionDeg: 0, rise: 0.05 } },
    { slope: { directionDeg: 0, rise: 1e-9 } },
    { holes: [rect(500, 500, 1500, 1500).reverse()] },
  ])("withholds full runs on a sloped or perforated slab %p", (change) => {
    const { elements } = commit(modelOf([levelRecord()]), {
      type: "create_element", elementId: "floor", kind: "slab", levelId: "lvl-1",
      placement: { kind: "area", outline: rect(0, 0, 2000, 3000), ...change }, size: { thicknessMm: 200 },
    });
    expect(repeatingAssemblyTakeoff(elements, "floor", pattern).status).toBe("not_assessed");
  });

  it("does not fill openings with full runs", () => {
    const cut = ceilingRecord("cut", rect(0, 0, 2000, 3000), [rect(500, 500, 1500, 1500).reverse()]);
    expect(repeatingAssemblyTakeoff({ cut }, "cut", pattern)).toMatchObject({ status: "not_assessed", faceArea: measure("area", 5, "m2") });
  });
});
