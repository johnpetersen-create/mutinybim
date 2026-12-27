import { asElementId } from "@permitzip/bim-kernel";
import { qty } from "@permitzip/bim-units";
import { featureLineRecord, gradingSurfaceRecord, padDrainageFindings, type FeatureLine, type GradingSurface } from "../src/index";

// A 10 m square pad with its floor at 0. Ground heights are set by distance out from the pad edge, in mm.
const PAD = 10_000;
const pad: FeatureLine = {
  id: "pad",
  name: "House",
  role: "building_pad",
  closed: true,
  vertices: [
    { xMm: 0, yMm: 0, elevationMm: 0 },
    { xMm: PAD, yMm: 0, elevationMm: 0 },
    { xMm: PAD, yMm: PAD, elevationMm: 0 },
    { xMm: 0, yMm: PAD, elevationMm: 0 },
  ],
};

/** Rings of ground around the pad, `[distance out, height]`, joined into one surface. */
function ground(rings: readonly (readonly [number, number])[]): GradingSurface {
  const mm = (v: number) => qty("length", v, "mm");
  const points = rings.flatMap(([out, z], r) =>
    [
      [-out, -out],
      [PAD + out, -out],
      [PAD + out, PAD + out],
      [-out, PAD + out],
    ].map(([x, y], i) => ({ id: `p${r}-${i}`, easting: mm(x!), northing: mm(y!), elevation: mm(z) })),
  );
  const faces = [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }];
  for (let r = 1; r < rings.length; r++) {
    for (let i = 0; i < 4; i++) {
      const [a, b, c, d] = [(r - 1) * 4 + i, (r - 1) * 4 + ((i + 1) % 4), r * 4 + ((i + 1) % 4), r * 4 + i];
      faces.push({ a, b: d, c }, { a, b: c, c: b });
    }
  }
  return { id: "fg", name: "Finished grade", role: "proposed", linearUnit: "mm", sourceLinearUnit: "mm", points, faces };
}

const findings = (rings: readonly (readonly [number, number])[]) =>
  padDrainageFindings(
    { pad: featureLineRecord(asElementId("pad"), pad), fg: gradingSurfaceRecord(asElementId("fg"), ground(rings)) },
    { units: "metric" },
  );

describe("ground that falls toward a building whose floor sits above it", () => {
  it("is reported even though the ground never reaches the floor", () => {
    // 150 mm below the floor at the wall, 60 mm below it 3 m out: a 3% fall toward the wall.
    const found = findings([[0, -150], [3000, -60]]);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain("3.0%");
  });

  it("measures from the foot of a curb below the floor", () => {
    // 63.7 mm of rise over 1,524 - 250 = 1,274 mm, not the entire offset from the pad.
    const found = findings([[0, 0], [250, -150], [1524, -86.3]]);
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("5.0%");
    expect(found[0]?.message).toMatch(/over 1\s274 mm/);
  });

  it("subtracts the same curb distance when the terrain ends at the 500 mm fallback", () => {
    const found = findings([[0, 0], [250, -150], [500, -137.5]]);
    expect(found[0]?.message).toContain("over 250 mm (5.0%)");
  });

  it.each([0, 10])("uses the full run when the lowest ground beside the wall is %i mm above the floor", (low) => {
    const found = findings([[0, 25], [250, low], [1524, 76.2]]);
    expect(found[0]?.message).toMatch(/over 1\s524 mm \(5\.0%\)/);
  });

  it("does not flag a level apron below a curb", () => {
    expect(findings([[0, 0], [250, -150], [1524, -150]])).toHaveLength(0);
  });

  it("is not reported when the ground falls away", () => {
    expect(findings([[0, -150], [3000, -300]])).toHaveLength(0);
  });

  it("is not reported for level ground", () => {
    expect(findings([[0, -150], [3000, -150]])).toHaveLength(0);
  });

  it("is not reported when a swale between the wall and the rise carries the water off", () => {
    expect(findings([[0, -150], [700, -260], [1500, -60], [3000, -60]])).toHaveLength(0);
  });

  it("finds a swale between the 300 mm wall zone and the former first sample at 381 mm", () => {
    expect(findings([[0, -150], [300, -150], [340, -160], [380, -149], [3000, -60]])).toHaveLength(0);
  });

  it("still reports ground above the floor", () => {
    expect(findings([[0, 0], [3000, 90]])).toHaveLength(1);
  });
});
