/** @jest-environment node */
import { catalogElementId } from "@permitzip/bim-kernel";
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import { DETAILING_TYPE, OPENING_MODELS, RULE_IDS } from "../src";
import { apply, detailerSet, door, emptyModel, level, saveDetailing, saveSet, setValues, wall } from "./helpers/model";

afterEach(() => { jest.restoreAllMocks(); });

it("shares one exploration per door across catalog readers after the 64-entry verdict cache fills", () => {
  const set = detailerSet();
  // Each door uses different supported timers. A scoped catalog edit visits them in the same order for each rule.
  const count = 65;
  const commands = Array.from({ length: count }, (_, i) => {
    const hw = `HW-${i}`;
    return [
      wall(`W-${i}`, i),
      door(`D-${i}`, `W-${i}`),
      saveSet(hw),
      saveDetailing(hw, { strikeTimeTicks: 1 + (i % 10), entryWindowTicks: 1 + Math.floor(i / 10), exitSwitchInput: "other_input" }),
      setValues([`D-${i}`], { "openings.hardware_set": hw }),
    ];
  }).flat();
  const model = apply(set, emptyModel("door-detailer-catalog"), [level, ...commands]);
  const ids = withPackSet(set, () => [catalogElementId(DETAILING_TYPE, "HW-0")]);
  const spec = jest.spyOn(OPENING_MODELS["STR-1"], "spec");
  const warnings = runPackLint(model, set, { ids }).filter((f) => f.rule === RULE_IDS.forcedDoorAlarm);
  expect(warnings).toHaveLength(count);
  expect(spec.mock.calls.length).toBeLessThanOrEqual(count);

  // Editing just the detailing leaves the door object alone. Its old warning must still clear.
  const fixed = apply(set, model, [saveDetailing("HW-0", {}, "HW-0")]);
  const after = runPackLint(fixed, set, { ids }).filter((f) => f.rule === RULE_IDS.forcedDoorAlarm);
  expect(after).toHaveLength(count - 1);
  expect(after.some((f) => f.elementIds.includes("D-0"))).toBe(false);
});
