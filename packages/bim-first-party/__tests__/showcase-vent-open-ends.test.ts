/**
 * @jest-environment node
 *
 * Showcase P-119: four vents under one ceiling and one roof. The two that end
 * open below the roof are reported by vent-roof-review; the one through the
 * roof and the capped one are not. Beside them a vent with no roof over it ends
 * open below Level 2 (reported), a lavatory's own vent is capped (an error) and
 * a bathtub's vent wet vents a water closet (not reported).
 */
import { placedConnectorProblems, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { analyzeVentLayout } from "@permitzip/bim-pack-plumbing";
import { createShowcaseDemoModel } from "../src/seed";
import { VENT_WET_TUB, VENT_CAPPED_LAV, VENT_END_ATTIC, VENT_END_NO_ROOF, VENT_END_ROOM, VENT_OPEN_ENDS_ELEVATION, VENT_OPEN_ENDS_SHEET, VENT_OPEN_ENDS_SYSTEM, ventLinkedRoofRows } from "../src/seed/showcase-vent-open-ends";

describe("Showcase P-119: vents that end open below the roof", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });

  it("connects the tub vent to the modeled stub at its foot", () => {
    const tub = m.elements[VENT_WET_TUB];
    const type = tub?.kind === "part" ? m.elements[tub.typeId] : undefined;
    if (tub?.kind !== "part" || type?.kind !== "part_type") throw new Error("Missing the vented tub.");
    expect(tub.links?.v?.elementId).toEqual(`${VENT_WET_TUB}-v-s1`);
    expect(placedConnectorProblems(type.definition, tub.values)).toEqual([]);
  });

  it("reports the three open vents and the capped one, and nothing else in the Showcase", () => {
    const engine = new LintEngine();
    engine.build(m);
    const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } });
    expect(findings.filter((f) => f.rule === "vent-roof-terminal")).toEqual([]);
    const found = findings.filter((f) => f.rule === "vent-roof-review");
    expect(found.map((f) => [f.severity, ...f.elementIds]).sort()).toEqual([["warning", `${VENT_END_ATTIC}-s1`], ["warning", `${VENT_END_ROOM}-s1`], ["warning", `${VENT_END_NO_ROOF}-s1`]]);
    const [traps, ...more] = findings.filter((f) => f.rule === "unvented-fixture-trap");
    expect(more).toEqual([]);
    expect(traps).toMatchObject({ severity: "error", subject: "fixture_vent_capped", message: "L-P119's vent is capped at every end, so no air reaches its trap (IPC 901.2 / 904.1)" });
    expect(traps?.elementIds).toContain(VENT_CAPPED_LAV);
  });

  it("tabulates the same vents under a linked roof: measured where its faces were read, by hand where only its bounds were", () => {
    expect(ventLinkedRoofRows(m).map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "string" ? v : `${Math.round(v.mm / 304.8)} ft`])))).toEqual([
      { vent: "A: THROUGH ROOF", top: "15 ft", roof: "11 ft", measured: "Nothing reported", bounds: "Reported: check by hand" },
      { vent: "B: OPEN IN ATTIC", top: "11 ft", roof: "13 ft", measured: "Reported: ends open below the roof", bounds: "Reported: check by hand" },
      { vent: "C: OPEN IN ROOM", top: "8 ft", roof: "15 ft", measured: "Reported: ends open below the roof", bounds: "Reported: check by hand" },
      { vent: "D: CAPPED", top: "11 ft", roof: "17 ft", measured: "Nothing reported", bounds: "Nothing reported" },
    ]);
  });

  it("has no other venting finding on its own system, and its elements are valid", () => {
    expect([...new Set(analyzeVentLayout(m).findings.filter((f) => f.systemId === VENT_OPEN_ENDS_SYSTEM).map((f) => f.code))]).toEqual(["vent_pipe_open_below_roof", "vent_pipe_open_below_level"]);
    expect(validateModel(m).filter((issue) => issue.elementIds.some((id) => id.startsWith("p119-")))).toEqual([]);
    expect(m.elements[VENT_OPEN_ENDS_SHEET]?.kind).toBe("sheet");
    expect(m.elements[VENT_OPEN_ENDS_ELEVATION]?.kind).toBe("view");
  });
});
