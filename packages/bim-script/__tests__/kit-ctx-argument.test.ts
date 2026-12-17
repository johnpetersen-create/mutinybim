/**
 * @jest-environment node
 *
 * A namespace kit call that leaves out the script context. Found live: a
 * script wrote `rendering.setSiteContext({ surroundingMassing, replace })`;
 * the check said nothing and the run stopped with "spec must be an object",
 * which never says ctx is missing; `rendering.materials()` with no ctx ran
 * quietly. Fails on the kit before: the source check didn't look at a known
 * function's first argument, and the run had no shared ctx check.
 */
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { ScriptRunError, building, ctxFirstKitCalls, defineScript, kitUseWarnings, rendering, routes, runScript, sliceModel, units, type ScriptContext } from "../src/index";
import * as kit from "../src/index";

const script = (imports: string, body: string) => [`import { ${imports} } from "@permitzip/bim-script";`, 'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {', body, "} });", ""].join("\n");

const model: ModelState = {
  modelId: "ctx-arg-test",
  revision: asRevision(1),
  settings: DEFAULT_SETTINGS,
  connections: [],
  elements: { L1: { id: "L1" as never, kind: "level", name: "Level 1", elevationMm: 0 } as never },
};

describe("a namespace kit call without the script context", () => {
  describe("bim_check_output's kit check (kitUseWarnings)", () => {
    it("names the call, its line and the ctx-first form, for an object literal where ctx belongs", () => {
      const found = kitUseWarnings(script("defineScript, rendering, units", "  rendering.setSiteContext({\n    surroundingMassing: [],\n    replace: true,\n  });"));
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ line: 3, rule: "kit" });
      expect(found[0]?.message).toContain("rendering.setSiteContext with an object literal where the script context belongs");
      expect(found[0]?.message).toContain("rendering.setSiteContext(ctx, spec)");
      expect(found[0]?.message).toContain("write rendering.setSiteContext(ctx, { ... })");
    });

    it("flags a call with no arguments, and a literal on the next line", () => {
      const found = kitUseWarnings(script("defineScript, rendering", "  const all = rendering.materials();\n  rendering.realisticView(\n    { name: \"Hero\" },\n  );"));
      expect(found.map((w) => w.line)).toEqual([3, 4]);
      expect(found[0]?.message).toContain("rendering.materials with no arguments");
      expect(found[0]?.message).toContain("write rendering.materials(ctx)");
      expect(found[1]?.message).toContain("rendering.realisticView with an object literal");
    });

    it("ignores example text and inline comments, even before a real call on the same line", () => {
      const found = kitUseWarnings(script("defineScript, rendering", [
        '  const example = "Try rendering.materials({})";',
        '  const n = 1; // rendering.materials()',
        '  /* rendering.materials() */ rendering.materials(/* missing ctx */ {});',
      ].join("\n")));
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ line: 5, rule: "kit" });
      expect(found[0]?.message).toContain("rendering.materials with an object literal");
    });

    it("covers every namespace, not only rendering", () => {
      const found = kitUseWarnings(script("defineScript, building, civil, documents, units", '  building.wall({ level: "L1", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(10), y: units.ft(0) } });\n  documents.sheet("A-101");\n  civil.featureLine([]);'));
      expect(found.map((w) => w.message.split(" with ")[0])).toEqual(["Line 3 calls building.wall", "Line 4 calls documents.sheet", "Line 5 calls civil.featureLine"]);
      expect(found[1]?.message).toContain("a text literal");
      expect(found[2]?.message).toContain("a list literal");
    });

    it("leaves alone ctx under any name, functions that take no ctx, comments and a script's own variable", () => {
      expect(kitUseWarnings(script("defineScript, rendering, routes, units", "  rendering.setSiteContext(ctx, { replace: true });\n  const kit = rendering(ctx);\n  kit.setSiteContext({ replace: true });\n  const size = routes.round(units.in(10));"))).toEqual([]);
      expect(kitUseWarnings(script("defineScript, rendering", "  const c = ctx;\n  rendering.materials(c);\n  // rendering.setSiteContext({ replace: true }) was the old way"))).toEqual([]);
      expect(kitUseWarnings(script("defineScript, rendering", "  const rendering = { setSiteContext(spec: unknown) { return spec; } };\n  rendering.setSiteContext({ replace: true });"))).toEqual([]);
    });
  });

  describe("the run (one shared guard over every namespace)", () => {
    it("stops rendering.setSiteContext({ ... }) with words that say ctx is missing", async () => {
      const def = defineScript({
        kind: "layout",
        reads: { levels: true },
        parameters: {},
        run() {
          (rendering.setSiteContext as unknown as (spec: unknown) => void)({ surroundingMassing: [], replace: true });
        },
      });
      const run = runScript(def, { slice: sliceModel(model, { levels: true }), values: {}, scriptHash: "ctx-arg" });
      await expect(run).rejects.toThrow(ScriptRunError);
      await expect(run).rejects.toThrow(
        "rendering.setSiteContext(ctx, spec): the first argument must be the script context (ctx) your script's run was given, and this call got an object { surroundingMassing, replace }. Pass ctx first: rendering.setSiteContext(ctx, spec).",
      );
    });

    it("stops rendering.materials() instead of running quietly, and runs rendering.materials(ctx)", async () => {
      const without = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) { ctx.report("materials", (rendering.materials as unknown as () => unknown[])().length); } });
      await expect(runScript(without, { slice: sliceModel(model, { levels: true }), values: {}, scriptHash: "ctx-arg-2" })).rejects.toThrow("rendering.materials(ctx, filter): the first argument must be the script context (ctx) your script's run was given, and this call got nothing.");
      const withCtx = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) { ctx.report("materials", rendering.materials(ctx).length); } });
      const out = await runScript(withCtx, { slice: sliceModel(model, { levels: true }), values: {}, scriptHash: "ctx-arg-3" });
      expect(typeof out.report?.[0]?.value).toBe("number");
    });

    it("refuses an empty options object before a read can silently fall back to the catalogue", async () => {
      const without = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) { ctx.report("materials", rendering.materials({} as ScriptContext).length); } });
      await expect(runScript(without, { slice: sliceModel(model, { levels: true }), values: {}, scriptHash: "ctx-empty" })).rejects.toThrow(/rendering.materials.*Pass ctx first/);
      expect(() => rendering({} as ScriptContext).materials()).toThrow(/rendering.*Pass ctx first/);
    });

    it("guards every ctx-first namespace function the reference declares", () => {
      const calls = [...ctxFirstKitCalls().values()];
      expect(calls.length).toBeGreaterThan(300);
      expect(new Set(calls.map((c) => c.namespace)).size).toBeGreaterThanOrEqual(18);
      for (const call of calls) {
        const fn = (kit as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[call.namespace]?.[call.member];
        expect({ call: call.member, fn: typeof fn }).toEqual({ call: call.member, fn: "function" });
        expect(call.params[0]).toBe("ctx");
        let message = "";
        try {
          fn!({ id: "spec-where-ctx-belongs" });
        } catch (err) {
          message = (err as Error).message;
        }
        expect({ call: `${call.namespace}.${call.member}`, message: message.split(":")[0] }).toEqual({ call: `${call.namespace}.${call.member}`, message: `${call.namespace}.${call.member}(${call.params.join(", ")})` });
      }
    });

    it("lets a hand-made context through, and functions that take no ctx", () => {
      const sent: unknown[] = [];
      const ctx = { id: (p?: string) => `${p ?? "x"}-1`, edit: (c: unknown) => void sent.push(c) } as unknown as ScriptContext;
      expect(() => building.wall(ctx, { level: "L1", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(10), y: units.ft(0) }, heigth: units.ft(10) } as unknown as Parameters<typeof building.wall>[1])).toThrow(/Unknown wall option "heigth"/);
      expect(routes.round(units.in(10))).toBeDefined();
    });
  });
});
