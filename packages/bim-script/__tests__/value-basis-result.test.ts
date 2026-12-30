/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, asRevision, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { BASIS_POINT } from "@permitzip/bim-kernel/basis";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet } from "@permitzip/bim-kernel/packs";
import type { ValueBasisResult } from "../src/kit-value-basis";
import { building, defineScript, runScript, sliceModel, type ScriptContext } from "../src";

const FEATURES = ["elements:core", "values:basis"];
const base = { version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "architecture" as const } };
const MODEL: ModelState = {
  modelId: "value-basis-result", revision: asRevision(2), connections: [], settings: DEFAULT_SETTINGS,
  elements: Object.fromEntries(([
    { id: asElementId("lvl-1"), version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
    { ...base, id: asElementId("w1"), kind: "wall", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thickness: 200, height: 3000, wallType: "Exterior" },
    { ...base, id: asElementId("w2"), kind: "wall", start: { x: 6000, y: 0 }, end: { x: 6000, y: 4000 }, thickness: 200, height: 2800, wallType: "Exterior" },
  ] as BimElement[]).map((e) => [e.id, e])),
};

async function run(body: (ctx: ScriptContext) => void, features = FEATURES, packs?: PackSet) {
  const script = defineScript({ kind: "layout", reads: { kinds: ["wall", "level"] }, parameters: {}, run: body });
  return runScript(script, { slice: sliceModel(MODEL, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:value-basis-result", ...(packs ? { packs } : {}) });
}
const reported = (out: Awaited<ReturnType<typeof run>>, label: string) => out.report?.find((r) => r.label === label)?.value;

it("carries a placeholder through a result that uses another result, and names it once", async () => {
  const out = await run((ctx) => {
    building.setValueBasis(ctx, { elementId: "w1", key: "height", basis: { maturity: "measured", source: { kind: "survey", ref: "Site visit" } } });
    building.setValueBasis(ctx, { elementId: "w2", basis: { maturity: "assumed", source: { kind: "person", ref: "Placeholder wall" } } });
    const low = building.valueBasisResult(ctx, [{ elementId: "w1", key: "height" }, { elementId: "w2", key: "height" }], ([a, b]) => Math.min(Number(a), Number(b)));
    const clear = building.valueBasisResult(ctx, [low, low, { elementId: "w1", key: "thickness" }], ([h, , t]) => Number(h) - Number(t));
    ctx.report("low", { value: low.value, weakest: low.weakest, summary: low.summary });
    ctx.report("clear", { value: clear.value, weakest: clear.weakest, placeholders: clear.placeholders.map((p) => p.elementId), notRecorded: clear.notRecorded.map((p) => p.key), summary: clear.summary });
  });
  expect(reported(out, "low")).toEqual({ value: 2800, weakest: "assumed", summary: "Weakest: Assumed. Depends on a placeholder: wall w2 height." });
  expect(reported(out, "clear")).toEqual({
    value: 2600, weakest: "assumed", placeholders: ["w2"], notRecorded: ["thickness"],
    summary: "Weakest: Assumed. Depends on a placeholder: wall w2 height. Not recorded: wall w1 thickness.",
  });
  if (out.kind !== "edits") throw new Error("expected edits");
  expect(out.batches.flatMap((b) => b.commands.map((c) => c.type))).toEqual(["set_element_basis", "set_element_basis"]);
});

it("refuses a result whose input changed after it was read, a key the record doesn't store, and an older server", async () => {
  await expect(run((ctx) => {
    const first = building.valueBasisResult(ctx, [{ elementId: "w1", key: "height" }], ([h]) => h);
    building.setValueBasis(ctx, { elementId: "w1", key: "height", basis: { maturity: "measured" } });
    building.valueBasisResult(ctx, [first], ([h]) => h);
  })).rejects.toThrow(/changed after an earlier result read it/);
  await expect(run((ctx) => { building.valueBasisResult(ctx, [{ elementId: "w1", key: "hieght" }], ([h]) => h); })).rejects.toThrow(/stores no value "hieght"/);
  await expect(run((ctx) => { building.setValueBasis(ctx, { elementId: "w1", key: "height", basis: { maturity: "measured" } }); }, ["elements:core"])).rejects.toThrow(/older version/);
});

it("keeps a calculation from changing the live wall or the next result's basis", async () => {
  const out = await run((ctx) => {
    building.setValueBasis(ctx, { elementId: "w1", basis: { maturity: "assumed" } });
    const first = building.valueBasisResult(ctx, [{ elementId: "w1" }], ([wall]) => {
      Reflect.set(wall as object, "height", 20);
      return 1;
    });
    Reflect.set(first.inputs[0]?.basis as object, "maturity", "measured");
    const next = building.valueBasisResult(ctx, [first, { elementId: "w1", key: "height" }], ([, h]) => h);
    ctx.report("wall", { height: next.value, weakest: next.weakest });
  });
  expect(reported(out, "wall")).toEqual({ height: 3000, weakest: "assumed" });
});

it("does not turn a misspelled key into a whole-record clear", async () => {
  const ref = { elementId: "w1", kye: "height" };
  await expect(run((ctx) => {
    building.setValueBasis(ctx, { elementId: "w1", basis: { maturity: "assumed" } });
    building.setValueBasis(ctx, { ...ref, basis: null });
  })).rejects.toThrow(/kye/);
});

it("refuses a misspelled read option", async () => {
  const ref = { elementId: "w1", kye: "height" };
  await expect(run((ctx) => { ctx.report("inputs", building.valueBasisResult(ctx, [ref], ([v]) => v).inputs.length); })).rejects.toThrow(/kye/);
  await expect(run((ctx) => { ctx.report("inputs", building.valueBasisResult(ctx, [{ elementId: "constructor" }], ([v]) => v).inputs.length); })).rejects.toThrow(/No element/);
});

it("ranks with this run's registered rungs", async () => {
  const pack = definePack({ id: "zq", name: "Test inspection", version: "1.0.0", kernel: "^" + PACK_CONTRACT_VERSION }, [
    contribute(BASIS_POINT, [{ id: "zq.witnessed", label: "Witnessed", order: 75 }]),
  ]);
  const out = await run((ctx) => {
    const ref = { elementId: "w1", key: "height" };
    building.setValueBasis(ctx, { ...ref, basis: { maturity: "zq.witnessed" } });
    const result = building.valueBasisResult(ctx, [ref], ([v]) => v);
    ctx.report("basis", [result.inputs[0]!.words, result.weakest, result.unranked.length]);
  }, FEATURES, PackSet.create([pack]));
  expect(reported(out, "basis")).toEqual(["Witnessed", "zq.witnessed", 0]);
});

it("refuses a change to a dependency during calculation", async () => {
  const ref = { elementId: "w1", key: "height" };
  await expect(run((ctx) => {
    building.valueBasisResult(ctx, [ref], ([v]) => {
      building.setValueBasis(ctx, { ...ref, basis: { maturity: "measured" } });
      return v;
    });
  })).rejects.toThrow(/changed/);
});

it("refuses a result from another run on the same records", async () => {
  const ref = { elementId: "w1", key: "height" };
  let previous: ValueBasisResult;
  await run((ctx) => {
    previous = building.valueBasisResult(ctx, [ref], ([v]) => v);
    ctx.report("value", previous.value);
  });
  await expect(run((ctx) => { building.valueBasisResult(ctx, [previous], ([v]) => v); })).rejects.toThrow(/in this run/);
});

it("binds a write to the element, key and basis it validated", async () => {
  const out = await run((ctx) => {
    let ids = 0, keys = 0, bases = 0;
    building.setValueBasis(ctx, {
      get elementId() { return ++ids === 1 ? "w1" : "w2"; },
      get key() { return ++keys === 1 ? "height" : "thickness"; },
      get basis() { return { maturity: ++bases === 1 ? "measured" : "assumed" }; },
    });
    const height = building.valueBasisResult(ctx, [{ elementId: "w1", key: "height" }], ([v]) => v);
    ctx.report("captured", [ids, keys, bases, height.value, height.weakest]);
  });
  expect(reported(out, "captured")).toEqual([1, 1, 1, 3000, "measured"]);
});

it("names an assumed parent even when an added rung ranks below assumed", async () => {
  const pack = definePack({ id: "zq", name: "Test inspection", version: "1.0.0", kernel: "^" + PACK_CONTRACT_VERSION }, [
    contribute(BASIS_POINT, [{ id: "zq.sketch", label: "Sketch", order: 5 }]),
  ]);
  const out = await run((ctx) => {
    const ref = { elementId: "w1", key: "height" };
    building.setValueBasis(ctx, { elementId: "w1", basis: { maturity: "assumed" } });
    building.setValueBasis(ctx, { ...ref, basis: { maturity: "zq.sketch" } });
    const result = building.valueBasisResult(ctx, [ref], ([v]) => v);
    ctx.report("summary", [result.weakest, result.placeholders.map((row) => row.elementId)]);
  }, FEATURES, PackSet.create([pack]));
  expect(reported(out, "summary")).toEqual(["zq.sketch", ["w1"]]);
});
