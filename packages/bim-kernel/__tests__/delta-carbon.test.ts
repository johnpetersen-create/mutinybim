/** @jest-environment node */
import {
  carbonQuantityDeltas,
  type DeltaCarbonFactorSourceDef,
  type QuantityDeltaEvidence,
} from "../src";

const baseSource = (factors: ReturnType<DeltaCarbonFactorSourceDef["factors"]>): DeltaCarbonFactorSourceDef => ({
  id: "epd-test-2026",
  source: "Test EPD Dataset",
  version: "v1.0",
  effectiveDate: "2026-12-01",
  factors: () => factors,
});

describe("carbonQuantityDeltas (#2274, #2147)", () => {
  it("computes complete A1-A3 carbon deltas with unit conversion and attribution", () => {
    const deltas: QuantityDeltaEvidence[] = [
      {
        group: "code:firm:csi_2018:03 30 00",
        classification: { system: "firm:csi_2018", code: "03 30 00" },
        measure: "qto.volume",
        unit: "m3",
        delta: 10,
        label: "+13.1 yd3 of 03 30 00",
      },
      {
        group: "class:test.pipe",
        classId: "test.pipe",
        measure: "qto.length",
        unit: "m",
        delta: -3.048, // exactly -10 ft
        label: "-10 ft of pipe",
      },
    ];
    const source = baseSource([
      {
        id: "epd-conc-30",
        classification: { system: "firm:csi_2018", code: "03 30 00" },
        measure: "qto.volume",
        per: "m3",
        kgCO2ePerUnit: 320,
        module: "A1-A3",
        description: "30 MPa concrete",
      },
      {
        id: "epd-pipe",
        classId: "test.pipe",
        measure: "qto.length",
        per: "ft",
        kgCO2ePerUnit: 15,
        module: "A1-A3",
      },
    ]);

    const result = carbonQuantityDeltas(deltas, source);
    expect(result.source).toEqual({
      id: "epd-test-2026",
      source: "Test EPD Dataset",
      version: "v1.0",
      effectiveDate: "2026-12-01",
    });
    expect(result.module).toBe("A1-A3");
    expect(result.coverage).toEqual({ status: "complete", factoredCount: 2, unfactoredCount: 0 });
    expect(result.unfactored).toEqual([]);
    expect(result.lines).toHaveLength(2);
    expect(result.lines[0]).toMatchObject({ factorId: "epd-conc-30", quantity: 10, per: "m3", kgCO2e: 3200 });
    expect(result.lines[1]).toMatchObject({ factorId: "epd-pipe", per: "ft", kgCO2e: -150 });
    expect(result.lines[1]?.quantity).toBeCloseTo(-10, 6);
    expect(result.totalKgCO2e).toBeCloseTo(3050, 6);
  });

  it("flags unfactored lines and unit mismatches explicitly and returns totalKgCO2e: null when nothing is factored", () => {
    const deltas: QuantityDeltaEvidence[] = [
      { group: "class:test.unmatched", classId: "test.unmatched", measure: "qto.count", unit: "ea", delta: 3, label: "+3 unmatched" },
      { group: "class:test.badunit", classId: "test.badunit", measure: "qto.length", unit: "m", delta: 5, label: "+5 m bad unit" },
    ];
    const source = baseSource([
      // Factor is per m3, delta is in m -> incompatible unit
      { id: "epd-badunit", classId: "test.badunit", measure: "qto.length", per: "m3", kgCO2ePerUnit: 50 },
    ]);

    const result = carbonQuantityDeltas(deltas, source);
    expect(result.coverage).toEqual({ status: "unfactored", factoredCount: 0, unfactoredCount: 2 });
    expect(result.totalKgCO2e).toBeNull(); // NEVER silently 0!
    expect(result.lines).toEqual([]);
    expect(result.unfactored).toHaveLength(2);
    expect(result.unfactored[0]?.reason).toContain("No A1-A3 carbon factor");
    expect(result.unfactored[1]?.reason).toContain("Unit mismatch");
  });

  it("reports partial coverage when only some lines match and keeps demolition and existing work separate", () => {
    const deltas: QuantityDeltaEvidence[] = [
      { group: "class:test.a", classId: "test.a", measure: "qto.count", unit: "ea", delta: 2, label: "+2 item A" },
      { group: "class:test.b", classId: "test.b", measure: "qto.count", unit: "ea", delta: 4, label: "+4 item B" },
      { group: "class:test.a", classId: "test.a", work: "demolition", measure: "qto.count", unit: "ea", delta: 1, label: "+1 item A to demolish" },
      { group: "class:test.a", classId: "test.a", work: "existing", measure: "qto.count", unit: "ea", delta: 5, label: "+5 existing item A" },
    ];
    const source = baseSource([
      { id: "fac-a-new", classId: "test.a", measure: "qto.count", per: "ea", kgCO2ePerUnit: 100 },
    ]);

    const result = carbonQuantityDeltas(deltas, source);
    expect(result.coverage).toEqual({ status: "partial", factoredCount: 1, unfactoredCount: 2 });
    expect(result.totalKgCO2e).toBe(200);
    expect(result.unfactored.map((u) => u.label)).toEqual(["+4 item B", "+1 item A to demolish"]);
    expect(result.existing).toEqual([{ group: "class:test.a", label: "+5 existing item A" }]);
  });

  it("respects limited-part specificity (e.g. sizeGroup / typeId) and unchanged alsoMeasured rows", () => {
    const deltas: QuantityDeltaEvidence[] = [
      {
        group: "class:test.run|15\"",
        classId: "test.run",
        measure: "qto.length",
        unit: "m",
        delta: 10,
        label: '+10 m of 15" run',
        parts: [
          {
            typeId: "t-15",
            stageId: null,
            systemId: null,
            systemKind: null,
            classId: "test.run",
            sizeGroup: '15"',
            delta: 10,
            label: '+10 m of 15" run',
          },
        ],
      },
      {
        group: "class:test.wall",
        classId: "test.wall",
        measure: "qto.area",
        unit: "m2",
        delta: 12,
        label: "+12 m2 wall",
        alsoMeasured: ["qto.length"],
      },
    ];
    const source = baseSource([
      { id: "fac-run-generic", classId: "test.run", measure: "qto.length", per: "m", kgCO2ePerUnit: 20 },
      { id: "fac-run-15", classId: "test.run", sizeGroup: '15"', measure: "qto.length", per: "m", kgCO2ePerUnit: 45 },
      { id: "fac-wall-len", classId: "test.wall", measure: "qto.length", per: "m", kgCO2ePerUnit: 80 },
    ]);

    const result = carbonQuantityDeltas(deltas, source);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({ factorId: "fac-run-15", kgCO2e: 450 });
    expect(result.unchanged).toEqual([{ group: "class:test.wall", label: "+12 m2 wall", factoredBy: ["qto.length"] }]);
    expect(result.coverage).toEqual({ status: "complete", factoredCount: 1, unfactoredCount: 0 });
  });

  it("refuses non-A1-A3 modules, negative factors, and malformed sources", () => {
    expect(() =>
      carbonQuantityDeltas([], baseSource([{ id: "f1", classId: "a", measure: "qto.count", per: "ea", kgCO2ePerUnit: -5 }])),
    ).toThrow(/kgCO2ePerUnit/);
    expect(() =>
      carbonQuantityDeltas([], baseSource([{ id: "f2", classId: "a", measure: "qto.count", per: "ea", kgCO2ePerUnit: 10, module: "D" as "A1-A3" }])),
    ).toThrow(/A1-A3/);
    expect(() =>
      carbonQuantityDeltas([], { id: "", source: "s", version: "1", factors: () => [] }),
    ).toThrow(/id/);
  });
});
