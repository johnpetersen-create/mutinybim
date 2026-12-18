/**
 * @jest-environment node
 *
 * Showcase S-601 (#1226): a precast bay checked structure against structure.
 * The campus steel frame and the S-601 bay report no member clash and no
 * short or missing seat. Elsewhere on the Showcase, the S-202 ramp's
 * spandrels (#1208), whose upper support isn't modeled, and S-501's
 * face-hung spandrels (#1223) warn under struct.beam_end_unsupported that
 * they bear on nothing; S-501's tees sit 3 in. on LB-1 where 4 in. is
 * required, an error under struct.bearing_length. The S-601 tees' 4 in.
 * seats are measured: a project minimum of 5 in. reports each at 4 in.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding, type LintConfig } from "@permitzip/bim-lint";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { SHOWCASE_PRECAST_BAY_IDS } from "../src/seed/showcase-precast-bearing";

const model = createShowcaseDemoModel("showcase-1226");

const free = (mark: string) => [`${mark} bears on nothing at its end: no seat, no member it frames into, no column under it`, `${mark} bears on nothing at its start: no seat, no member it frames into, no column under it`];
/**
 * Beam ends the free-end check reports elsewhere on the Showcase, each a warning under its own rule id:
 * S-202's ramp (#1208) draws sloped framing only, and S-501's face-hung spandrels (#1223) aren't connected
 * to anything yet (#1214). The load path names the same ends.
 */
// S-506 (#923) shows two beams with their own section, resting on nothing: a section demonstration, not a frame.
const FREE_END_WARNINGS = [...free("SP-1"), ...free("SP-2"), ...free("SP-N"), ...free("SP-S"), ...free("SO-L1"), ...free("SO-B1")].sort();
/**
 * S-501 (#1223) seats its three 62 ft 12DT30s 3 in. on LB-1's ledge; the larger of clear span / 180 and 3 in.
 * is 4 in. (ACI 318-19 16.2.6.2), so the bearing check reports each one there. Left for S-501's owner to settle.
 */
const S501_SHORT_SEATS = ["DT-1", "DT-2", "DT-3"].map((m) => `${m} bears 3" on LB-1 at its start; it needs 4" (clear span/180, at least 3")`);
const elsewhere = (f: Finding) => f.elementIds.some((id) => id.startsWith("ramp-") || id.startsWith("s501-") || id.startsWith("s506-"));
const inBay = (f: Finding) => f.elementIds.some((id) => id.startsWith("pc-"));
const STRUCTURE_RULES = new Set(["struct.member_clash", "struct.bearing_length", "struct.beam_end_unsupported"]);

function structure(config: Partial<LintConfig> = {}): Finding[] {
  return withModelStatePacks(model, () => {
    const engine = new LintEngine();
    engine.build(model, []);
    return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination", ...config } }).filter((f) => STRUCTURE_RULES.has(f.rule));
  });
}

describe("Showcase S-601: precast bearing and member coordination (#1226)", () => {
  it("S-601 and the campus report no structural member clash and no short or missing seat", () => {
    const found = structure();
    expect(found.filter((f) => !elsewhere(f)).map((f) => f.message)).toEqual([]);
    expect(found.filter(inBay)).toEqual([]);
    expect(found.filter((f) => f.rule === "struct.member_clash")).toEqual([]);
  });

  it("free beam ends elsewhere are warnings under struct.beam_end_unsupported, never struct.bearing_length", () => {
    const found = structure();
    const freeEnds = found.filter((f) => f.rule === "struct.beam_end_unsupported");
    expect(freeEnds.map((f) => f.message).sort()).toEqual(FREE_END_WARNINGS);
    expect(freeEnds.every((f) => f.severity === "warning")).toBe(true);
    const bearing = found.filter((f) => f.rule === "struct.bearing_length");
    expect(bearing.map((f) => f.message).sort()).toEqual(S501_SHORT_SEATS);
    expect(bearing.every((f) => f.severity === "error" && f.elementIds.includes("s501-lb1"))).toBe(true);
  });

  it("measures each tee's seat on its girder's ledge: 4 in.", () => {
    const found = structure({ rule_overrides: { "struct.bearing_length": { params: { min_bearing_in: 5 } } } }).filter(inBay);
    expect(found.map((f) => f.message).sort()).toEqual([
      "DT-1 bears 4\" on IT-1 at its start; it needs 5\" (clear span/180, at least 5\")",
      "DT-1 bears 4\" on IT-2 at its end; it needs 5\" (clear span/180, at least 5\")",
      "DT-2 bears 4\" on IT-1 at its start; it needs 5\" (clear span/180, at least 5\")",
      "DT-2 bears 4\" on IT-2 at its end; it needs 5\" (clear span/180, at least 5\")",
    ]);
    for (const f of found) expect(f.elementIds).toEqual(expect.arrayContaining([expect.stringMatching(/^pc-dt-/), expect.stringMatching(/^pc-it-/)]));
  });

  it("keeps both nominal seat dimensions readable on the metric copy of S-601", () => {
    const metric = showcaseInUnits(model, "metric");
    const id = "sheet-s601-precast-bearing";
    const svg = sceneToSvg(buildSheetSceneFor(metric, id, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("INCHES [MM]");
    expect(svg).toContain("4 [101.6]");
    expect(svg).toContain("3 [76.2]");
    expect(sheetProof(metric, id, { projectName: "Showcase" }).counts.unit_leak).toBe(0);
  });

  it("the existing wall EW-1 demolished in New Construction never clashes with the tees; kept, it clashes with both", () => {
    const wall = model.elements[SHOWCASE_PRECAST_BAY_IDS.existingWall];
    expect(wall).toMatchObject({ kind: "wall", phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    // struct.member_clash is what checks.clashes runs for types ["structure"] and ["hard"].
    const check = (m: typeof model) => withModelStatePacks(m, () => {
      const engine = new LintEngine();
      engine.build(m, []);
      return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } })
        .filter((f) => f.rule === "struct.member_clash" && f.elementIds.includes(SHOWCASE_PRECAST_BAY_IDS.existingWall));
    });
    expect(check(model)).toEqual([]);
    // The same wall kept for good: it stands with the tees, and each tee clashes with it.
    const kept = { ...model, elements: { ...model.elements, [wall!.id]: { ...wall!, phaseDemolished: undefined } } } as typeof model;
    const clashes = check(kept).map((f) => f.message).sort();
    expect(clashes).toEqual([
      expect.stringMatching(/^DT-1 and EW-1 overlap .*not a joint$/),
      expect.stringMatching(/^DT-2 and EW-1 overlap .*not a joint$/),
    ]);
  });

  it("prints the bay, its section and the check basis on S-601", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-s601-precast-bearing", { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("STRUCTURE AGAINST STRUCTURE");
    expect(svg).toContain("EW-1 (DASHED IN THE SECTION) IS DEMOLISHED");
    expect(svg).toContain("TEMPORARY WORK");
    expect(svg).toContain("struct.bearing_length");
    expect(svg).toContain("struct.beam_end_unsupported");
    expect(model.elements[SHOWCASE_PRECAST_BAY_IDS.tees[0]]?.kind).toBe("beam");
  });
});
