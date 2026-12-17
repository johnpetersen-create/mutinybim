/**
 * @jest-environment node
 *
 * door_detailer.forced_door_alarm (#338): a normal exit that raises the controller's forced-door alarm is its own
 * warning, apart from egress_model's errors. One made-up door D-1 in a made-up wall, hardware set HW-1 (Openings) and
 * its detailing (this add-on). Nothing here describes a real door, product or place.
 */
import { findingId } from "@permitzip/bim-lint";
import { runPackLint } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { DOOR_DETAILER_RULES, RULE_IDS } from "../src";
import { apply, detailerSet, door, emptyModel, level, saveDetailing, saveSet, setValues, wall } from "./helpers/model";

const set = detailerSet();
const OURS = new Set<string>(Object.values(RULE_IDS));
const A = RULE_IDS.forcedDoorAlarm;
const E = RULE_IDS.egressModel;

function model(setFields: Record<string, string> = {}, detailing: Record<string, unknown> = {}): ModelState {
  return apply(set, emptyModel("door-detailer-forced-alarm"), [
    level,
    wall("W-1", 0),
    door("D-1", "W-1", {}),
    saveSet("HW-1", setFields),
    saveDetailing("HW-1", detailing),
    setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
  ]);
}

const ours = (m: ModelState) => runPackLint(m, set).filter((f) => OURS.has(f.rule));
const WRONG_INPUT = { exitSwitchInput: "other_input" };

describe("door_detailer.forced_door_alarm", () => {
  it("is its own warning-level rule, not one of egress_model's errors", () => {
    const rule = DOOR_DETAILER_RULES.find((r) => r.id === A);
    expect([A, rule?.severity, rule?.title]).toEqual(["door_detailer.forced_door_alarm", "warning", "Door's wired hardware raises a forced-door alarm on a normal exit"]);
  });

  it.each([
    ["STR-1", {}, "D-1: STR-1 model fails NoFalseForcedDoorAlarm (forced-door alarm on a normal exit) in 1 step: inside exit; set HW-1."],
    ["MOR-1", { opening: "MOR-1" }, "D-1: MOR-1 model fails NoFalseForcedDoorAlarm (forced-door alarm on a normal exit) in 1 step: inside exit; set HW-1."],
  ] as const)("%s with the exit switch on the wrong input: one warning, and no egress error", (_, opening, message) => {
    const out = ours(model({}, { ...opening, ...WRONG_INPUT }));
    expect(out.map((f) => [f.rule, f.severity, f.elementIds, f.message])).toEqual([[A, "warning", ["D-1"], message]]);
  });

  it("the same doors wired as designed give no finding", () => {
    expect(ours(model())).toEqual([]);
    expect(ours(model({}, { opening: "MOR-1" }))).toEqual([]);
  });

  it("egress errors are unchanged: a door that also breaks an egress property keeps its error, beside the warning", () => {
    // Use a supported set so both findings come from the same checked opening.
    const access = { outsidePlate: "exit_request_input" };
    const out = ours(model({}, { ...access, ...WRONG_INPUT }));
    expect(out.map((f) => [f.rule, f.severity, f.message])).toEqual([
      [E, "error", "D-1: STR-1 model fails AuthorizedRelease (strike released without a card or inside exit) in 2 steps: outside plate, controller releases strike; set HW-1."],
      [A, "warning", "D-1: STR-1 model fails NoFalseForcedDoorAlarm (forced-door alarm on a normal exit) in 1 step: inside exit; set HW-1."],
    ]);
    // Adding the warning must leave the original error and finding ID intact.
    const alone = ours(model({}, access));
    expect(alone.map((f) => [f.rule, f.message])).toEqual([[E, out[0]!.message]]);
    expect(findingId(E, out[0]!.elementIds, [], out[0]!.subject)).toBe(findingId(E, alone[0]!.elementIds, [], alone[0]!.subject));
    expect([out[0]!.subject, out[1]!.subject]).toEqual(["HW-1/STR-1:AuthorizedRelease", "HW-1/STR-1:NoFalseForcedDoorAlarm"]);
  });

  it("a door whose only fault is an egress one gets no alarm warning", () => {
    expect(ours(model({}, { outsidePlate: "exit_request_input" })).map((f) => [f.rule, f.severity])).toEqual([[E, "error"]]);
  });
});
