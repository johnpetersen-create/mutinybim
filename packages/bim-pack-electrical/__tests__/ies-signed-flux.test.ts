/** @jest-environment node */
import { parseIesFile } from "../src/photometrics/ies-parser";

function signedWeb(type: 2 | 3, rows: string, lumensPerLamp = -1) {
  return parseIesFile(`IESNA:LM-63-2002
TILT=NONE
1 ${lumensPerLamp} 1 3 3 ${type} 2 1 1 0
1 1 10
-90 0 90
-90 0 90
${rows}`);
}

describe.each([2, 3] as const)("LM-63 signed web type %i", (type) => {
  it("preserves flux when an asymmetric beam is mirrored across either axis", () => {
    // Each linear bias is odd about 100 cd. Opposite directions cancel the
    // bias, leaving 100 cd over a hemisphere of 2π sr, or 200π lm.
    for (const rows of [
      "200 200 200\n100 100 100\n0 0 0",
      "0 0 0\n100 100 100\n200 200 200",
      "200 100 0\n200 100 0\n200 100 0",
      "0 100 200\n0 100 200\n0 100 200",
    ]) {
      const web = signedWeb(type, rows);
      expect(web.totalLumens).toBeCloseTo(200 * Math.PI, 1);
      expect(web.downwardLumens).toBeCloseTo(200 * Math.PI, 1);
      expect(web.upwardLumens).toBe(0);
    }
  });

  it("integrates the vertical profile with a single horizontal plane", () => {
    // A linear tent from -90 to 90 degrees averages 50 cd over
    // longitude. Integrating across all latitudes gives 100π lm.
    const web = parseIesFile(`IESNA:LM-63-2002
TILT=NONE
1 -1 1 3 1 ${type} 2 1 1 0
1 1 10
-90 0 90
0
0 100 0`);
    expect(web.totalLumens).toBeCloseTo(100 * Math.PI, 1);
    expect(web.downwardLumens).toBeCloseTo(100 * Math.PI, 1);
    expect(web.upwardLumens).toBe(0);
  });

  it("keeps lamp ratings separate from integrated flux", () => {
    // I(h) = 100 × (1 - |h| / (π/2)) cd. The signed horizontal angle h
    // is latitude, so π × integral(I(h) cos(h) dh) = 400 lm.
    const web = signedWeb(type, "0 0 0\n100 100 100\n0 0 0", 500);
    expect(web.totalLumens).toBe(500);
    expect(web.downwardLumens).toBeCloseTo(400, 0);
    expect(web.upwardLumens).toBe(0);
  });

  it("still rejects negative candela on the negative half of the grid", () => {
    expect(() => signedWeb(type, "-1 0 0\n100 100 100\n0 0 0")).toThrow(/Negative candela/);
  });
});
