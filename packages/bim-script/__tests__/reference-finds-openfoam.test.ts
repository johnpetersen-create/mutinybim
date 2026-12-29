/** @jest-environment node */
import { searchHits } from "../src/discovery";

describe("external OpenFOAM results in the script reference", () => {
  it.each([true, false])("finds both external grid imports with compact cards = %s", cards => {
    const hits = searchHits("openfoam", cards).slice(0, 3);
    for (const name of ["thermal.setVelocitySlice", "thermal.setTracerSlice"]) {
      const hit = hits.find(h => h.kind === "function" && h.name === name);
      expect(hit).toBeDefined();
      expect(hit && "summary" in hit ? hit.summary : "").toContain("Run OpenFOAM separately");
    }
  });

  it.each([
    ["OpenFOAM velocity", "thermal.setVelocitySlice"],
    ["tracer playback", "thermal.setTracerSlice"],
    ["OpenFOAM tracer", "thermal.setTracerSlice"],
  ])("%s leads to the matching field", (query, name) => {
    expect(searchHits(query, true)[0]?.name).toBe(name);
  });
});
