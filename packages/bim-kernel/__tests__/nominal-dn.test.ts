import { nominalDn, nominalDnText, nominalPipeInches, nominalSizeText, sizeLabel } from "../src";

const IN = 25.4;

describe("metric nominal pipe sizes (DN, ISO 6708)", () => {
  it.each([
    [0.5, 15],
    [0.75, 20],
    [1, 25],
    [1.25, 32],
    [1.5, 40],
    [2, 50],
    [2.5, 65],
    [3, 80],
    [3.5, 90],
    [4, 100],
    [6, 150],
    [8, 200],
    [12, 300],
    [15, 375],
    [48, 1200],
  ])('%s" is DN%s', (inches, dn) => {
    expect(nominalDn(inches * IN)).toBe(dn);
  });

  it("round trips single inch and DN designations without inferring a nominal from an unqualified measurement", () => {
    for (const inches of [0.125, 0.25, 0.375, 0.5, 0.75, 1, 1.25, 1.5, 2.5, 3, 4, 12]) {
      const pipe = { shape: "pipe" as const, nominalMm: inches * IN, material: "copper" as const };
      for (const units of ["imperial", "metric"] as const) expect(nominalPipeInches(nominalSizeText(pipe, units))).toBe(inches);
    }
    for (const label of ["1-1/2 in.", '1 1/2"', "1½″", "DN 40"]) expect(nominalPipeInches(label)).toBe(1.5);
    for (const label of ['1/0"', "12.7", "15 mm", "DN15-DN10", "DN13", '1/2" - 3/8"']) expect(nominalPipeInches(label)).toBeNull();
  });

  it("maps a stored inch size to its DN, not its rounded millimetres (3\" is DN80, not DN76)", () => {
    expect(nominalDnText(76.2)).toBe("DN80");
  });

  it("keeps a size drawn to a metric nominal as its own millimetres", () => {
    expect(nominalDn(110)).toBe(110);
    expect(nominalDn(100)).toBe(100);
  });

  it("prints a pipe's size in the model's units; imperial is unchanged", () => {
    const pipe = { shape: "pipe" as const, nominalMm: 1.5 * IN, material: "copper" as const };
    expect(nominalSizeText(pipe)).toBe('1½"');
    expect(nominalSizeText(pipe, "imperial")).toBe('1½"');
    expect(nominalSizeText(pipe, "metric")).toBe("DN40");
    expect(sizeLabel(pipe, "metric")).toMatch(/^DN40 .*copper$/);
    expect(sizeLabel(pipe, "imperial")).toMatch(/^1½" .*copper$/);
  });

  it("preserves raw metric sizes outside the nominal tolerance, even near a listed row", () => {
    const pvc = { shape: "pipe" as const, material: "pvc" as const, nominalMm: 110 };
    expect(nominalSizeText(pvc, "metric")).toBe("110 mm");
    expect(sizeLabel(pvc, "metric")).toBe("110 mm PVC");
    expect(nominalSizeText({ ...pvc, nominalMm: 76 }, "metric")).toBe("76 mm");
    expect(nominalSizeText({ ...pvc, nominalMm: 76.18 }, "metric")).toBe("DN80");
    expect(nominalSizeText({ ...pvc, nominalMm: 76.17 }, "metric")).toBe("76.17 mm");
    expect(nominalSizeText({ ...pvc, nominalMm: 110.125 }, "metric")).toBe("110.125 mm");
  });

  it("uses only a declared material size when the material has no product table", () => {
    const rcp = { shape: "pipe" as const, materialId: "civil.rcp", material: "pe" as const, nominalMm: 15 * IN };
    expect(nominalSizeText(rcp, "metric")).toBe("DN375");
    expect(nominalSizeText({ ...rcp, nominalMm: 13 * IN }, "metric")).toBe('13"');
    expect(nominalSizeText({ ...rcp, material: "steel" }, "metric")).toBe('15"');
    expect(nominalSizeText({ ...rcp, spec: "missing" }, "metric")).toBe('15"');
    expect(nominalSizeText({ ...rcp, materialId: "civil.dip", material: "steel", nominalMm: 4 * IN }, "metric")).toBe("DN100");
  });

  it("keeps full and short product labels consistent without substituting a built-in fallback", () => {
    const pp = { shape: "pipe" as const, nominalMm: 3 * IN, material: "pp_r" as const };
    expect(sizeLabel(pp, "metric")).toBe("90 mm PP-R");
    expect(sizeLabel(pp, "imperial")).toBe('3" PP-R');
    expect(sizeLabel({ ...pp, materialId: "custom.absent" }, "metric")).toMatch(/^3" /);
    expect(sizeLabel({ ...pp, spec: "absent" }, "metric")).toMatch(/^3" /);
  });

  it.each([[0.5, "SDR 9"], [1.25, "SDR 10"]] as const)("uses the actual %s inch product for full dimension ratios", (n, designation) => {
    const pe = { shape: "pipe" as const, nominalMm: n * IN, material: "pe" as const, spec: "sdr11" };
    for (const units of ["imperial", "metric"] as const) {
      expect(sizeLabel(pe, units)).toContain(designation);
      expect(sizeLabel({ ...pe, materialId: "custom.absent" }, units)).toContain(" sdr11 ");
      expect(sizeLabel({ ...pe, materialId: "civil.rcp" }, units)).toContain(" sdr11 ");
      expect(sizeLabel({ ...pe, nominalMm: n * IN + 0.5 }, units)).not.toContain(designation);
    }
  });

  it("leaves duct sizes to the duct formatter", () => {
    const duct = { shape: "rect" as const, width: 300, height: 200 };
    expect(nominalSizeText(duct, "metric")).toBe("300x200");
  });
});
