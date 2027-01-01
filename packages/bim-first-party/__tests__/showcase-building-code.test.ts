/**
 * @jest-environment node
 *
 * Sheet A-1080 (#1227): two parking decks beside the Showcase stair, checked
 * by the architecture pack's IBC 2021 rules. The sheet prints the measured
 * results; the Showcase's lint findings carry the same failures.
 */
import { storedViewportOverhangs } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";

describe("Showcase A-1080: building code check", () => {
  const model = createShowcaseDemoModel();

  it("prints the garage and stair results on its sheet, in a group hidden elsewhere", () => {
    expect(model.elements["sheet-a1080-building-code"]).toMatchObject({ kind: "sheet", number: "A-1080" });
    expect(model.elements["group-a1080-building-code"]).toMatchObject({ entry: { defaultVisibility: "hide" } });
    const viewport = model.elements["vp-a1080-building-code"];
    expect(viewport).toMatchObject({ kind: "viewport", sheetId: "sheet-a1080-building-code" });
    expect(storedViewportOverhangs(model, ["vp-a1080-building-code"])).toEqual([]);
    const text = JSON.stringify(model.elements["note-a1080-building-code"]);
    for (const row of [
      "FAIL 406.2.2 (Deck P1) Garage deck clear height 6'-8",
      "FAIL 406.5.2 (Deck P1) Garage tier Level 1 is not open enough: openings 17.5% of the wall area (min 20%)",
      "FAIL 406.4.3 (Deck P2) deck edge 3: vehicle barrier only 24 in. high",
      "FAIL 1015.2, 1015.3 (Deck P2) slab edge 3: guard only 24 in. high",
      "PASS 406.5.2 (Deck P2) Garage tier Level 2",
      "PASS 1011.5.2 (Stair) Stair flight 1: 11 risers at 6.5 in., treads 11 in.",
      "PASS (Stair) Stair flight 1: no wall or column of this model in the way, up to 6'-8\" above the nosings.",
      "FAIL 1011.2 (Stair) Stair width 36 in. is under the 44 in. minimum",
    ]) expect(text).toContain(row.replace(/"/g, '\\"'));
  });

  it("reports the same failures as lint findings, each at its rule's severity", () => {
    const findings = withModelStatePacks(model, () => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: DEFAULT_LINT_CONFIG });
    }).filter((f) => f.rule.startsWith("architecture.") && f.elementIds.some((id) => String(id).startsWith("a1080-")));
    expect(findings.map((f) => `${f.rule} ${f.severity} ${[...f.elementIds].sort().join(",")}`).sort()).toEqual([
      "architecture.garage_clear_height error a1080-deck-p1,a1080-soffit",
      "architecture.garage_openness warning a1080-deck-p1",
      "architecture.garage_vehicle_barrier error a1080-deck-p2,a1080-wall-p2-n",
      "architecture.guard_height error a1080-deck-p2,a1080-wall-p2-n",
    ]);
  });
});
