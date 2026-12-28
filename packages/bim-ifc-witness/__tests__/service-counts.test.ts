/**
 * @jest-environment node
 *
 * verify_services.py pins how many pipes, inline accessories and coverings the
 * four plumbing examples export, so a run lost before the export cannot shrink
 * what IfcOpenShell checks. Its IfcOpenShell check doesn't run in CI, so when
 * an example changed on purpose (#2377) the pinned counts went stale unseen
 * (#2644). This builds the same examples and counts what the checker counts.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_SETTINGS, asRevision, gatedRecordFeatures, type BimElement } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { runScript, sliceModel, type ScriptDefinition } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import commercialKitchen from "../../bim-script/examples/commercial-kitchen-dwv-grease";
import waterRecirc from "../../bim-script/examples/domestic-water-recirc-pressure-loss";
import fuelGas from "../../bim-script/examples/fuel-gas-hybrid-pressure";
import plumbingRiser from "../../bim-script/examples/plumbing-riser";

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const EXAMPLES: Record<string, ScriptDefinition> = {
  "plumbing-riser": plumbingRiser,
  "commercial-kitchen-dwv-grease": commercialKitchen,
  "domestic-water-recirc-pressure-loss": waterRecirc,
  "fuel-gas-hybrid-pressure": fuelGas,
};

/** The CASES table, read from the checker itself so the two can't disagree. */
function pinnedCounts(): Record<string, Record<string, number>> {
  const source = readFileSync(resolve(__dirname, "../fidelity/verify_services.py"), "utf8").replace(/\r\n/g, "\n");
  const table = /^CASES = \{\n([\s\S]*?)\n\}/m.exec(source)?.[1];
  if (!table) throw new Error("verify_services.py has no CASES table");
  const cases: Record<string, Record<string, number>> = {};
  for (const [, name, counts] of table.matchAll(/^\s*"([^"]+)": \{([^}]*)\},?$/gm)) {
    cases[name!] = Object.fromEntries([...counts!.matchAll(/"([^"]+)": (\d+)/g)].map(([, count, n]) => [count!, Number(n)]));
  }
  return cases;
}

async function build(def: ScriptDefinition) {
  const m = new Log({ modelId: "service-counts", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const out = await runScript(def, { slice: sliceModel(m.head, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:service-counts" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  for (const batch of out.batches) m.ok(batch);
  return Object.values(m.head.elements);
}

/** What verify_services.py counts: pipe runs, accessories hosted inline on a run, and insulated elements. */
function counts(elements: readonly BimElement[]) {
  const pipes = elements.filter((el) => el.kind === "run_segment" && el.size.shape === "pipe").length;
  const inline = elements.filter((el) => el.kind === "run_fitting" && el.host && el.ports.length === 0).length;
  const coverings = elements.filter((el) => "insulation" in el && el.insulation).length;
  return { pipes, "inline accessories": inline, coverings };
}

beforeAll(() => installFirstPartyAddOns());

test("the checker pins counts for exactly the four service examples", () => {
  expect(Object.keys(pinnedCounts()).sort()).toEqual(Object.keys(EXAMPLES).sort());
});

test.each(Object.keys(EXAMPLES))("%s builds what verify_services.py expects", async (name) => {
  expect(counts(await build(EXAMPLES[name]!))).toEqual(pinnedCounts()[name]);
}, 60_000);
