/**
 * @jest-environment node
 *
 * A pack read learns which kinds the model it was handed holds in full (`scope.holdsAll`). A script's model is a
 * slice of its declared reads, so a kind pulled in only by id isn't whole; a host's model is whole. Without this, a
 * read that decides from what is missing (an add-on's "add example tables only if the model has none") can't tell an
 * absent record from one the script didn't read.
 */
import { DEFAULT_SETTINGS, asRevision, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { PACK_READ_POINT, PackSet, WHOLE_MODEL_READ_SCOPE, contribute, definePack, type PackReadScope } from "@permitzip/bim-kernel/packs";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, runScript, sliceModel, type ScriptOutput } from "@permitzip/bim-script";
import { sliceHoldsAll } from "../src/slice";

const seen: (PackReadScope | undefined)[] = [];
const pack = definePack({ id: "scopetest", name: "Scope test", version: "0.1.0", kernel: "^1.14.0", description: "A synthetic read that reports its scope." }, [
  contribute(PACK_READ_POINT, [{ id: "scopetest.sees", label: "What the read can rely on", run: (_m, _i, scope) => { seen.push(scope); return { catalog: scope?.holdsAll("service_catalog") ?? null, level: scope?.holdsAll("level") ?? null }; } }]),
]);

// One element the reads under test leave out, so the slice isn't the whole model.
const outside = { id: "lvl-1", kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 } as unknown as BimElement;
const model: ModelState = { modelId: "scope", revision: asRevision(0), elements: { [outside.id]: outside }, connections: [], settings: DEFAULT_SETTINGS };

async function readWith(reads: Record<string, unknown>, areaOnly = false): Promise<unknown> {
  const script = defineScript({ kind: "check", reads: reads as never, parameters: {}, run(ctx) { ctx.report("seen", ctx.read("scopetest.sees", {})); } });
  const out = (await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES, {}, { areaOnly }), values: {}, scriptHash: "sha256:scope", packs: PackSet.create([pack]) } as never)) as ScriptOutput;
  const report = (out as { report?: { label: string; value: unknown }[] }).report ?? [];
  return report.find((r) => r.label === "seen")?.value;
}

describe("pack read scope", () => {
  it("a script read gets its slice's scope: a kind it reads by id alone isn't whole", async () => {
    expect(await readWith({ ids: ["rec-1"] })).toEqual({ catalog: false, level: false });
    expect(await readWith({ levels: true, ids: ["rec-1"] })).toEqual({ catalog: true, level: true });
  });
  it("a kind named in reads.kinds, or reads.all, is whole", async () => {
    expect(await readWith({ kinds: ["service_catalog"] })).toEqual({ catalog: true, level: false });
    expect(await readWith({ all: true })).toEqual({ catalog: true, level: true });
  });
  it("a complete snapshot of one area cannot prove absence in the whole model", async () => {
    expect(await readWith({ all: true }, true)).toEqual({ catalog: false, level: false });
    expect(seen.at(-1)?.complete).toBe(false);
    expect(await readWith({ levels: true, kinds: ["service_catalog"] }, true)).toEqual({ catalog: false, level: false });
  });
  it("sliceHoldsAll trusts a complete slice", () => {
    expect(sliceHoldsAll({ complete: true, reads: {} as never }, "service_catalog")).toBe(true);
    expect(sliceHoldsAll({ reads: { ids: ["x"] } as never }, "service_catalog")).toBe(false);
  });
  it("the whole-model scope holds every kind", () => {
    expect(WHOLE_MODEL_READ_SCOPE.holdsAll("anything")).toBe(true);
  });
});
