/**
 * @jest-environment node
 *
 * The runnable reference for a detailing check (#877 review): examples/opt-in/showcase-check.ts, run as a script on a
 * model that pins Openings and this add-on, adds the add-on's Showcase doors and reports each faulty door's egress
 * finding, and nothing on the near misses. All values are made up.
 */
import { PackSet } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { runScript, sliceModel, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { addOnPack as OPENINGS } from "bim-pack-openings";
import { RULE_IDS, addOnPack } from "../src";

describe("examples/opt-in/showcase-check.ts on a model that pins the Door detailer", () => {
  it("adds the Showcase doors and reports exactly the five faulty doors' findings: four egress errors and DD-3's alarm warning", async () => {
    const { default: script } = (await import("../../bim-script/examples/opt-in/showcase-check")) as { default: ScriptDefinition };
    const model = createShowcaseDemoModel("dd-example", { optIn: [OPENINGS, addOnPack] });
    const packs = PackSet.create([OPENINGS, addOnPack]);
    const out = (await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:dd-example", packs } as never)) as ScriptOutput;
    const findings = ((out.report ?? []).find((r) => r.label === "Findings on the added Showcase")?.value ?? []) as { rule: string; message: string }[];
    const doors = (rule: string) => findings.filter((f) => f.rule === rule).map((f) => f.message.split(" ")[0]).sort();
    expect([doors(RULE_IDS.egressModel), doors(RULE_IDS.forcedDoorAlarm)]).toEqual([["DD-1", "DD-4", "DD-6", "DD-8"], ["DD-3"]]);
  }, 120_000);
});
