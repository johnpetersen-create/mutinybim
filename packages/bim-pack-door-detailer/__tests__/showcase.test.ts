/**
 * @jest-environment node
 *
 * The Showcase through the opt-in route (#447): the seed given Openings and this add-on adds the nine example doors,
 * and lint gives exactly the findings each door is there to show. All values are made up.
 */
import { runPackLint } from "@permitzip/bim-pack";
import { modelSetupOf } from "@permitzip/bim-kernel";
import { PackSet } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { addOnPack as OPENINGS } from "bim-pack-openings";
import { DETAILER_SHOWCASE_DOORS, PACK_ID, PACK_VERSION, RULE_IDS, addOnPack } from "../src";

const OURS = new Set<string>(Object.values(RULE_IDS));

describe("the Door detailer Showcase doors", () => {
  const model = createShowcaseDemoModel("dd-showcase", { optIn: [OPENINGS, addOnPack] });
  const findings = runPackLint(model, PackSet.create([OPENINGS, addOnPack]));

  it("pins the add-on beside Openings and adds the nine doors", () => {
    expect(modelSetupOf(model).pins).toEqual(expect.arrayContaining([{ id: PACK_ID, version: PACK_VERSION }]));
    for (const [n, mark] of [[1, "DD-1"], [2, "DD-2"], [3, "DD-3"], [4, "DD-4"], [5, "DD-5"], [6, "DD-6"], [7, "DD-7"], [8, "DD-8"], [9, "DD-9"]] as const) {
      expect(model.elements[`dd-door-${n}`]).toMatchObject({ kind: "opening", mark });
      expect(DETAILER_SHOWCASE_DOORS[mark]).toBeTruthy();
    }
  });

  it("keeps every Detailer finding exact, including the single MAG-1 error on DD-6 and ELR-2 error on DD-8", () => {
    const doorFindings = findings.filter((f) => f.elementIds.some((id) => id.startsWith("dd-door-")));
    expect(doorFindings.filter((f) => !OURS.has(f.rule))).toEqual([]);
    const ours = findings.filter((f) => OURS.has(f.rule));
    const E = [RULE_IDS.egressModel, "error"];
    // DD-3's forced-door alarm on a normal exit is a nuisance alarm: its own warning, not an egress error (#338).
    expect(ours.map((f) => [f.rule, f.severity])).toEqual([E, E, E, E, [RULE_IDS.forcedDoorAlarm, "warning"]]);
    expect(ours.map((f) => [f.elementIds, f.message])).toEqual([
      [["dd-door-1"], "DD-1: STR-1 model fails AuthorizedRelease (strike released without a card or inside exit) in 2 steps: outside plate, controller releases strike; set dd-hw-1."],
      [["dd-door-4"], "DD-4: CLS-1 model fails LockdownBlocksElectricalEntry (outside lever unlocked in lockdown) in 2 steps: lockdown, card; set dd-hw-4."],
      [["dd-door-6"], "DD-6: MAG-1 model fails FireRelease (mag lock stays powered in a fire alarm) in 1 step: fire alarm; set dd-hw-6."],
      [["dd-door-8"], "DD-8: ELR-2 model fails FireRelatches (latch stays retracted in a fire alarm) in 4 steps: card, fire alarm, 0.5 s, 0.5 s; set dd-hw-8."],
      [["dd-door-3"], "DD-3: STR-1 model fails NoFalseForcedDoorAlarm (forced-door alarm on a normal exit) in 1 step: inside exit; set dd-hw-3."],
    ]);
    for (const id of ["dd-door-2", "dd-door-5", "dd-door-7", "dd-door-9"]) {
      expect(findings.filter((f) => f.elementIds.includes(id))).toEqual([]);
    }
    for (const id of ["dd-door-6", "dd-door-8"]) expect(findings.filter((f) => f.elementIds.includes(id))).toHaveLength(1);
  });

  it("the standard Showcase, without the add-on, has none of the doors", () => {
    const plain = createShowcaseDemoModel("dd-plain", { optIn: [OPENINGS] });
    expect(plain.elements["dd-door-1"]).toBeUndefined();
  });
});
