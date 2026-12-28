/**
 * @jest-environment node
 *
 * A 19.05 mm body alone does not identify a ¾ in copper pipe. The native outside diameter
 * would be 22.225 mm, changing both the clearance envelope and the inferred product.
 */
import type { RunSegment } from "@permitzip/bim-kernel";
import { linkedReasons, material, plan, segment, start } from "./revit-mep-fixtures";

const COLD = { "System Classification": "Domestic Cold Water", "System Name": "Domestic Cold Water 1" };

describe("a pipe drawn at its nominal size", () => {
  it("keeps nominal-only geometry linked and accepts the actual listed outside diameter", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "¾ in", [0, 0, 3000], [3000, 0, 3000], { r: 19.05 / 2 });
    // Its true outside diameter still reads as before.
    const b = segment(t, "IFCPIPESEGMENT", "¾ in tube", [0, 2000, 3000], [3000, 2000, 3000], { r: 22.225 / 2 });
    t.pset("Mechanical", [a.id, b.id], COLD);
    material(t, "Copper", [a.id, b.id]);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual(["the file doesn't give a nominal diameter and its outside diameter doesn't identify a size in its material"]);
    const sizes = p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => r.size);
    expect(sizes).toEqual([expect.objectContaining({ shape: "pipe", material: "copper", nominalMm: 19.05 })]);
    expect(p.report.notes).not.toContain("Pipes drawn at their nominal size, not their outside diameter, came in at that nominal size");
  });

  it("a diameter that is no listed outside diameter and no listed nominal size stays linked", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Odd", [0, 0, 3000], [3000, 0, 3000], { r: 10 });
    t.pset("Mechanical", [a.id], COLD);
    material(t, "Copper", [a.id]);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual(["the file doesn't give a nominal diameter and its outside diameter doesn't identify a size in its material"]);
    expect(p.report.notes).not.toContain("Pipes drawn at their nominal size, not their outside diameter, came in at that nominal size");
  });
});
