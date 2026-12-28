// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase A-207: two flashed window openings from real pieces. The checks measure
 * the laps, pass the one that sheds and name the sill flashing that was put
 * behind the wall sheet. The install order comes from the same laps.
 */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { barriersOf, BARRIER_RULES } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { BARRIER_FINDINGS, BARRIER_GROUP, BARRIER_SHEET } from "../src/seed/showcase-barrier-laps";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

const model = createShowcaseDemoModel("showcase-a207");

describe("Showcase A-207: window flashing laps", () => {
  it("finds the sill flashing behind the wall sheet, and nothing on the opening beside it", () => {
    const found = withModelStatePacks(model, () => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: BARRIER_RULES.map((r) => r.id) });
    });
    expect(found.map((f) => [f.rule, f.elementIds.find((id) => id.startsWith("a207-lap"))])).toEqual(BARRIER_FINDINGS);
    expect(found[0]?.message).toMatch(/Wall sheet laps over RO-2 sill flashing.*faces uphill/);
  });

  it("measures the laps and puts the head flashing in before the wall sheet is laid down", () => {
    const { laps, order } = barriersOf(model);
    expect(laps).toHaveLength(16);
    expect(laps.filter((l) => l.lapMm === null || l.lapMm < (l.record.requiredMm ?? Infinity) - 0.5)).toEqual([]);
    const step = (text: string) => order.find((s) => s.text === text)?.step ?? NaN;
    expect(step("Install Wall sheet")).toBeLessThan(step("Install RO-1 sill flashing"));
    expect(step("Install RO-1 sill flashing")).toBeLessThan(step("Install RO-1 west jamb flashing"));
    expect(step("Install RO-1 head flashing")).toBeLessThan(step("Lay Wall sheet down over RO-1 head flashing"));
    // Behind the wall sheet, so the sheet waits for it.
    expect(step("Install RO-2 sill flashing")).toBeLessThan(step("Install Wall sheet"));
  });

  it("stays out of the building's schedules", () => {
    expect(isShowcaseStudyGroup(BARRIER_GROUP)).toBe(true);
  });

  it("prints with no overlaps", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, BARRIER_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    for (const text of ["WINDOW FLASHING LAPS", "SF-1", "SF-2", "HF-1"]) expect(svg).toContain(text);
    expect(svg).not.toMatch(/CEILING/); // the building's level heads
    expect(sheetProof(model, BARRIER_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});
