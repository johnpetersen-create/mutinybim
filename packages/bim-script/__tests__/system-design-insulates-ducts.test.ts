/**
 * @jest-environment node
 *
 * MutinyBench (#220) ED-13: "Add 1-1/2" duct wrap to all the supply air.
 * Return stays bare." The agent called mechanical.setSystemDesign with the
 * wrap, which stored it on the system (the insulation new runs get) and on no
 * duct already drawn, then told the person the supply was wrapped. A person
 * who insulates a system means its ducts: the helper now puts the insulation
 * on every duct and fitting of the system as well (one set_run_insulation,
 * scope system), so schedules, takeoffs and export see it. `existing: "keep"`
 * sets only the default for new runs, as before.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, equipment, mechanical, routes, runScript, sliceModel, units, type ScriptDefinition, type ScriptOutput } from "../src";

installFirstPartyAddOns();

function apply(model: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  let current = model;
  withUpgradePolicy(() => true, () => {
    for (const batch of output.batches) {
      for (const cmd of batch.commands) {
        const res = executeCommand(current, cmd);
        if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
        current = res.model;
      }
    }
  });
  return current;
}

async function run(model: ModelState, script: ScriptDefinition, selection: readonly string[] = []): Promise<{ model: ModelState; output: ScriptOutput }> {
  const slice = sliceModel(model, script.manifest.reads, selection, SERVER_FEATURES);
  const output = await runScript(script, { slice, values: {}, scriptHash: "sha256:ed-13" });
  return { model: apply(model, output), output };
}

/** ED-13's setup: a supply (sa-1: two straight pieces and an elbow) and a return (ra-1), both bare. */
async function ed13(): Promise<ModelState> {
  let m: ModelState = { modelId: "ed-13", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = withUpgradePolicy(() => true, () => {
    const r = executeCommand(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  });
  const setup = defineScript({
    kind: "route",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      routes.along(ctx, { level: "L1", domain: "duct", size: routes.rect(units.in(46), units.in(12)), system: { id: "sa-1", kind: "supply_air", name: "Supply air" }, height: units.ft(11), points: [{ x: units.ft(0), y: units.ft(5) }, { x: units.ft(0), y: units.ft(15) }, { x: units.ft(40), y: units.ft(15) }] });
      routes.along(ctx, { level: "L1", domain: "duct", size: routes.rect(units.in(24), units.in(12)), system: { id: "ra-1", kind: "return_air", name: "Return air" }, height: units.ft(11), points: [{ x: units.ft(10), y: units.ft(30) }, { x: units.ft(40), y: units.ft(30) }] });
    },
  });
  return (await run(m, setup)).model;
}

const pieces = (m: ModelState, systemId: string) =>
  Object.values(m.elements).filter((e): e is BimElement & { insulation?: { kind: string; thicknessMm: number; material?: string } } => (e.kind === "run_segment" || e.kind === "run_fitting") && "systemId" in e && e.systemId === systemId);

const wrap = (existing?: "apply" | "keep") =>
  defineScript({
    kind: "route",
    reads: { kinds: ["mep_system", "run_segment", "run_fitting"] },
    parameters: {},
    run(ctx) {
      mechanical.setSystemDesign(ctx, "sa-1", { insulation: { kind: "wrap", thickness: units.in(1.5) }, ...(existing ? { existing } : {}) });
    },
  });

describe("mechanical.setSystemDesign insulates the system's ducts (ED-13)", () => {
  it("every supply duct and fitting gets the 1-1/2 in wrap; the return stays bare", async () => {
    const base = await ed13();
    expect(pieces(base, "sa-1").filter((p) => p.kind === "run_segment")).toHaveLength(2);
    expect(pieces(base, "sa-1").some((p) => p.kind === "run_fitting")).toBe(true);
    const { model } = await run(base, wrap());
    for (const p of pieces(model, "sa-1")) expect([p.id, p.insulation?.kind, p.insulation?.thicknessMm]).toEqual([p.id, "wrap", 38.1]);
    for (const p of pieces(model, "ra-1")) expect([p.id, p.insulation]).toEqual([p.id, undefined]);
    const sa = model.elements["sa-1"];
    expect(sa?.kind === "mep_system" ? sa.design?.insulation : null).toMatchObject({ kind: "wrap", thicknessMm: 38.1 });
  });

  it("the preview reports how many duct pieces it insulated", async () => {
    const { output } = await run(await ed13(), wrap());
    const said = String(output.report?.find((r) => r.label === "mechanical.setSystemDesign")?.value ?? "");
    expect(said).toMatch(/on its 3 duct pieces/);
  });

  it('existing: "keep" sets only the default for new runs and says the ducts drawn are unchanged', async () => {
    const { model, output } = await run(await ed13(), wrap("keep"));
    for (const p of pieces(model, "sa-1")) expect([p.id, p.insulation]).toEqual([p.id, undefined]);
    const said = String(output.report?.find((r) => r.label === "mechanical.setSystemDesign")?.value ?? "");
    expect(said).toContain("new runs");
    expect(said).toContain("not insulated");
  });

  it.each([
    ["exisitng", "keep", /exisitng.*did you mean "existing"/],
    ["existing", "kepe", /existing.*"apply".*"keep"/],
  ] as const)("refuses %s = %s instead of stripping insulation from existing ducts", async (key, value, message) => {
    const wrapped = (await run(await ed13(), wrap("apply"))).model;
    const script = defineScript({
      kind: "route",
      reads: { kinds: ["mep_system", "run_segment", "run_fitting"] },
      parameters: {},
      run(ctx) {
        mechanical.setSystemDesign(ctx, "sa-1", { insulation: null, [key]: value });
      },
    });
    await expect(run(wrapped, script)).rejects.toThrow(message);
  });

  it("can clear the default and keep the wrap on existing ducts and fittings", async () => {
    const wrapped = (await run(await ed13(), wrap("apply"))).model;
    const script = defineScript({
      kind: "route",
      reads: { kinds: ["mep_system", "run_segment", "run_fitting"] },
      parameters: {},
      run(ctx) {
        mechanical.setSystemDesign(ctx, "sa-1", { insulation: null, existing: "keep" });
      },
    });
    const { model } = await run(wrapped, script);
    const system = model.elements["sa-1"];
    expect(system?.kind === "mep_system" && system.design?.insulation).toBeUndefined();
    expect(pieces(model, "sa-1")).toEqual(pieces(wrapped, "sa-1"));
  });

  it.each(["kinds", "all"])("protects existing wrap when a level or zone limits reads.%s", async (reads) => {
    const wrapped = (await run(await ed13(), wrap())).model;
    const clear = (existing: "apply" | "keep") => {
      const script = defineScript({
        kind: "route",
        reads: reads === "all" ? { all: true } : { kinds: ["mep_system", "run_segment", "run_fitting"] },
        parameters: {},
        run(ctx) {
          mechanical.setSystemDesign(ctx, "sa-1", { insulation: null, existing });
        },
      });
      // The host sent everything in its loaded area, not necessarily the whole system.
      const slice = sliceModel(wrapped, script.manifest.reads, [], SERVER_FEATURES, {}, { areaOnly: true });
      return runScript(script, { slice, values: {}, scriptHash: "sha256:ed-13" });
    };
    await expect(clear("apply")).rejects.toThrow(/level or zone.*existing: "keep"/);
    const output = await clear("keep");
    const kept = apply(wrapped, output);
    const system = kept.elements["sa-1"];
    expect(system?.kind === "mep_system" && system.design?.insulation).toBeUndefined();
    expect(pieces(kept, "sa-1")).toEqual(pieces(wrapped, "sa-1"));
    expect(output.report?.find((r) => r.label === "mechanical.setSystemDesign")?.value).toMatch(/without a level or zone/);
  });

  it("running it again changes nothing and is not refused", async () => {
    const once = (await run(await ed13(), wrap())).model;
    const twice = await run(once, wrap());
    for (const p of pieces(twice.model, "sa-1")) expect(p.insulation?.kind).toBe("wrap");
  });

  it("hydrates linked equipment/diffuser parts when reading only mep_system, run_segment and run_fitting", async () => {
    let base: ModelState = { modelId: "ed-13-linked", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    base = withUpgradePolicy(() => true, () => {
      const r = executeCommand(base, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    });
    const setup = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        const supply = routes.along(ctx, {
          level: "L1",
          domain: "duct",
          size: routes.rect(units.in(24), units.in(12)),
          system: { id: "sa-1", kind: "supply_air", name: "Supply air" },
          height: units.ft(11),
          points: [{ x: units.ft(0), y: units.ft(10) }, { x: units.ft(30), y: units.ft(10) }],
        });
        const diff = equipment.place(ctx, {
          level: "L1",
          type: "builtin:supply-diffuser-24@1",
          at: { x: units.ft(15), y: units.ft(10) },
          height: units.ft(9),
          mark: "SD-1",
        });
        mechanical.connectDiffusers(ctx, { from: [{ part: diff, cfm: 400 }], into: supply.segment(1) });
      },
    });
    const withDiffuser = (await run(base, setup)).model;
    expect(Object.values(withDiffuser.elements).some((e) => e.kind === "part")).toBe(true);
    // Reading only mep_system, run_segment and run_fitting (omitting "part", "part_type", "level") must not fail checkEdit.
    const { model } = await run(withDiffuser, wrap());
    const supplyPieces = pieces(model, "sa-1");
    expect(supplyPieces.length).toBeGreaterThanOrEqual(3);
    for (const p of supplyPieces) expect([p.id, p.insulation?.kind, p.insulation?.thicknessMm]).toEqual([p.id, "wrap", 38.1]);
  });

  it("refuses a partial selection slice instead of silently skipping unselected bare ducts", async () => {
    const base = await ed13();
    const segs = pieces(base, "sa-1").filter((p) => p.kind === "run_segment");
    expect(segs.length).toBe(2);
    const [firstSeg] = segs;
    if (!firstSeg) throw new Error("expected first supply segment");
    // Wrap only the first segment so it already matches the requested wrap while the rest of sa-1 stays bare.
    const partialWrapped = withUpgradePolicy(() => true, () => {
      const r = executeCommand(base, {
        type: "set_run_insulation",
        elementId: firstSeg.id,
        insulation: { kind: "wrap", thicknessMm: 38.1 },
        scope: "piece",
      });
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    });
    const bySelection = defineScript({
      kind: "route",
      reads: { ids: "selection" },
      parameters: {},
      run(ctx) {
        mechanical.setSystemDesign(ctx, "sa-1", { insulation: { kind: "wrap", thickness: units.in(1.5) } });
      },
    });
    await expect(run(partialWrapped, bySelection, [firstSeg.id])).rejects.toThrow(/run_segment.*run_fitting.*existing: "keep"/);
  });

  it('refuses an mep_system-only slice by default, and allows it with existing: "keep"', async () => {
    const base = await ed13();
    const systemOnly = (existing?: "apply" | "keep") =>
      defineScript({
        kind: "route",
        reads: { kinds: ["mep_system"] },
        parameters: {},
        run(ctx) {
          mechanical.setSystemDesign(ctx, "sa-1", { insulation: { kind: "wrap", thickness: units.in(1.5) }, ...(existing ? { existing } : {}) });
        },
      });
    await expect(run(base, systemOnly())).rejects.toThrow(/run_segment.*run_fitting.*existing: "keep"/);
    const kept = await run(base, systemOnly("keep"));
    const sa = kept.model.elements["sa-1"];
    expect(sa?.kind === "mep_system" ? sa.design?.insulation : null).toMatchObject({ kind: "wrap", thicknessMm: 38.1 });
    for (const p of pieces(kept.model, "sa-1")) expect(p.insulation).toBeUndefined();
  });

  it("normalizes untrimmed insulation material before checking for no-op", async () => {
    const withPaddedMaterial = defineScript({
      kind: "route",
      reads: { kinds: ["mep_system", "run_segment", "run_fitting"] },
      parameters: {},
      run(ctx) {
        mechanical.setSystemDesign(ctx, "sa-1", { insulation: { kind: "wrap", thickness: units.in(1.5), material: " fiberglass " } });
      },
    });
    const once = (await run(await ed13(), withPaddedMaterial)).model;
    for (const p of pieces(once, "sa-1")) expect(p.insulation?.material).toBe("fiberglass");
    const twice = await run(once, withPaddedMaterial);
    for (const p of pieces(twice.model, "sa-1")) expect(p.insulation?.material).toBe("fiberglass");
  });
});
