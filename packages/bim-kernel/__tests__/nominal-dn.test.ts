import { nominalDn, nominalDnText, nominalSizeText, sizeLabel } from "../src";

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

  it("leaves duct sizes to the duct formatter", () => {
    const duct = { shape: "rect" as const, width: 300, height: 200 };
    expect(nominalSizeText(duct, "metric")).toBe("300x200");
  });
});
