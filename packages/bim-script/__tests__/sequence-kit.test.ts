// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The `sequence` namespace, through real scripts on the model the
 * sequence-of-operation example built: what a script changes shows in the next
 * script's read of the steps, the balance and the tests.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, evaluateDiagram, executeCommand, withUpgradePolicy, type Command, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { controls, defineScript, runScript, sequence, sliceModel, thermal, type ScriptContext, type SequenceReview } from "../src";
import example from "../examples/sequence-of-operation";

installFirstPartyAddOns();

function commit(start: ModelState, commands: readonly Command[]): ModelState {
  return commands.reduce((model, command) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
    return { ...res.model, revision: asRevision(model.revision + 1) };
  }, start);
}
const commandsOf = (batches: readonly unknown[]) => batches.flatMap((b) => ((b as { commands?: readonly Command[] }).commands ?? [b as Command]));

async function outcome(model: ModelState, body: (ctx: ScriptContext) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }) {
  const script = defineScript({ kind: "route", reads, parameters: {}, notes: { publicNote: "Sequence kit test." }, run: (ctx) => { body(ctx); ctx.report("Ran", true); } });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sequence-kit" });
}
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const out = await outcome(model, body);
  if (out.kind === "edits") return commit(model, commandsOf(out.batches));
  throw new Error(JSON.stringify(out));
}
async function refused(model: ModelState, body: (ctx: ScriptContext) => void): Promise<string> {
  try {
    return JSON.stringify(await outcome(model, body));
  } catch (error) {
    return String(error);
  }
}
async function review(model: ModelState): Promise<SequenceReview> {
  let found: SequenceReview | null = null;
  await run(model, (ctx) => void (found = sequence.review(ctx, unitId)));
  if (!found) throw new Error("no review");
  return found;
}

let base: ModelState;
let unitId = "";
beforeAll(async () => {
  const empty = { modelId: "sequence", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS } as ModelState;
  const out = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sequence-example" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  base = commit(empty, commandsOf(out.batches));
  unitId = Object.values(base.elements).find((e) => e.kind === "part" && e.mark === "RTU-1")!.id;
}, 120_000);

describe("sequence kit", () => {
  it("the example writes a step for what the unit has and names the one setpoint it left out", async () => {
    const r = await review(base);
    expect(r.steps.map((s) => s.title)).not.toContain("Gas heat");
    expect(r.steps.flatMap((s) => s.problems.map((p) => p.message))).toEqual([expect.stringMatching(/"DX cooling" prints MISSING for Cooling stage 2 delay/)]);
    expect(r.simulation.covered).toBe(false);
    expect(r.tests.every((t) => t.simulated === null)).toBe(true);
  });

  it("a setpoint changed on the point changes the step's text, and a missing one prints MISSING", async () => {
    const step = (r: SequenceReview, title: string) => r.steps.find((s) => s.title === title)!.text;
    const before = await review(base);
    expect(step(before, "Morning purge")).toContain("500 CFM of outdoor air for 15 min");
    const point = Object.values(base.elements).find((e) => JSON.stringify(e).includes('"Morning purge time"'))!.id;
    const longer = await run(base, (ctx) => controls.setPoint(ctx, point, { setpoint: "25" }));
    expect(step(await review(longer), "Morning purge")).toContain("for 25 min");
    const blank = await run(base, (ctx) => controls.setPoint(ctx, point, { setpoint: null }));
    expect(step(await review(blank), "Morning purge")).toContain("for MISSING");
    const gone = await run(base, (ctx) => controls.removePoints(ctx, point));
    expect((await review(gone)).steps.find((s) => s.title === "Morning purge")!.problems).not.toEqual([]);
  });

  it("adds an outdoor enthalpy limit only when one is given, and prints it with the dry bulb limit", async () => {
    const economizer = async (m: ModelState) => (await review(m)).steps.find((s) => s.starter === "economizer")!.text;
    const purposes = (m: ModelState) => Object.values(m.elements).flatMap((e) => (String(e.kind) === "mechanical.control_point" ? [String((e as unknown as { values: Record<string, unknown> }).values["mechanical.point_purpose"])] : []));
    expect(purposes(base)).not.toContain("economizer.high_limit_enthalpy");
    expect(await economizer(base)).toContain("at or below 65 °F, open");
    // A sequence that is already there: add the point.
    const later = await run(base, (ctx) => void controls.addPoints(ctx, { device: unitId, points: [{ purpose: "economizer.high_limit_enthalpy", name: "Economizer high limit, outdoor enthalpy", tag: "ECON-HH", type: "AV", units: "Btu/lb", setpoint: "28" }] }));
    expect(await economizer(later)).toContain("at or below 65 °F and 28 Btu/lb, open");
    // A new one: `ehh` is offered, and added when it has a value.
    const bare = await run(base, (ctx) => sequence.removeSteps(ctx, sequence.review(ctx, unitId).steps.map((s) => s.id)));
    await run(bare, (ctx) => void ctx.report("Offered", expect(sequence.starter(ctx, unitId).optional.map((s) => [s.name_in_text, s.units])).toEqual([["ehh", "Btu/lb"], ["urhsp", "% RH"], ["dryoatmin", "°F"]])));
    const [without, given] = [await run(bare, (ctx) => void sequence.addStarter(ctx, unitId)), await run(bare, (ctx) => void sequence.addStarter(ctx, unitId, { setpoints: { ehh: "26" } }))];
    expect(purposes(without)).not.toContain("economizer.high_limit_enthalpy");
    expect(await economizer(given)).toContain("at or below 65 °F and 26 Btu/lb, open");
    // With no economizer step there is nothing for it to limit.
    expect(await refused(bare, (ctx) => void sequence.addStarter(ctx, unitId, { skip: ["economizer"], setpoints: { ehh: "26" } }))).toMatch(/no new setting "ehh"/);
  });

  it("prints only the optional drying settings supplied and keeps their points live", async () => {
    const bare = await run(base, (ctx) => sequence.removeSteps(ctx, sequence.review(ctx, unitId).steps.map((s) => s.id)));
    const drying = async (m: ModelState) => (await review(m)).steps.find((s) => s.starter === "dehumidification")!;
    const limits = await run(bare, (ctx) => void sequence.addStarter(ctx, unitId, { setpoints: { dryoatmin: "40" } }));
    const cutoff = await drying(limits);
    expect(cutoff.text).toContain("40 °F");
    expect(cutoff.refs.urhsp).toBeUndefined();
    const night = await run(bare, (ctx) => void sequence.addStarter(ctx, unitId, { setpoints: { urhsp: "65" } }));
    const target = await drying(night);
    expect(target.refs.dryoatmin).toBeUndefined();
    expect(target.text).toContain("65% RH");
    const changed = await run(night, (ctx) => controls.setPoint(ctx, target.refs.urhsp!, { setpoint: "68" }));
    expect((await drying(changed)).text).toContain("68% RH");
    expect(await refused(bare, (ctx) => void sequence.addStarter(ctx, unitId, { skip: ["dehumidification"], setpoints: { urhsp: "65" } }))).toMatch(/no new setting "urhsp"/);
  }, 60_000);

  it("asks for no dry bulb limit when the enthalpy limit given is the only one, and still asks when neither is", async () => {
    const limitless = { ...base, elements: Object.fromEntries(Object.entries(base.elements).map(([id, e]) => [id, e.kind === "part_type" ? { ...e, definition: { ...e.definition, sections: (e.definition.sections ?? []).map((s) => ({ ...s, params: Object.fromEntries(Object.entries(s.params ?? {}).filter(([k]) => k !== "economizer_high_limit_f")) })) } } : e])) } as ModelState;
    const bare = await run(limitless, (ctx) => sequence.removeSteps(ctx, sequence.review(ctx, unitId).steps.map((s) => s.id)));
    const started = async (setpoints: Readonly<Record<string, string>>) => {
      const m = await run(bare, (ctx) => void sequence.addStarter(ctx, unitId, { setpoints }));
      let gaps: readonly string[] = [];
      await run(m, (ctx) => void (gaps = thermal.unitOperatingModel(ctx, unitId).gaps.map((g) => g.id)));
      return {
        limits: Object.values(m.elements).flatMap((e) => (String(e.kind) === "mechanical.control_point" ? [String((e as unknown as { values: Record<string, unknown> }).values["mechanical.point_purpose"])] : [])).filter((p) => p.startsWith("economizer.high_limit")).sort(),
        says: /at or below (.*?), open/.exec((await review(m)).steps.find((s) => s.starter === "economizer")!.text)?.[1],
        gaps: gaps.filter((g) => g.startsWith("economizer.high_limit")),
      };
    };
    const [dryBulb, enthalpy] = ["economizer.high_limit", "economizer.high_limit_enthalpy"];
    expect(await started({ ehh: "28" })).toEqual({ limits: [enthalpy], says: "28 Btu/lb", gaps: [] });
    expect(await started({ ehi: "65", ehh: "28" })).toEqual({ limits: [dryBulb, enthalpy], says: "65 °F and 28 Btu/lb", gaps: [] });
    // Neither, or one with no value in it.
    const nothingGiven: readonly Readonly<Record<string, string>>[] = [{}, { ehh: " " }];
    for (const none of nothingGiven) expect(await started(none)).toEqual({ limits: [dryBulb], says: "MISSING", gaps: [dryBulb] });
  }, 60_000);

  it("edits and removes a step, and prints the change on BA-102", async () => {
    const id = (await review(base)).steps.find((s) => s.title === "Morning purge")!.id;
    const edited = await run(base, (ctx) => sequence.setStep(ctx, id, { title: "Night purge", text: "Flush with {unit.outdoor_air} for {purge.setpoint}." }));
    const view = Object.values(edited.elements).find((e): e is ViewElement => e.kind === "view" && e.name.includes("SEQUENCE"))!;
    expect(JSON.stringify(evaluateDiagram(edited.elements, view, "imperial")!.items)).toContain("NIGHT PURGE");
    const removed = await run(edited, (ctx) => sequence.removeSteps(ctx, id));
    expect((await review(removed)).steps.map((s) => s.id)).not.toContain(id);
  });

  it("refuses a second starter, an unknown setting and text that names no point", async () => {
    expect(await refused(base, (ctx) => void sequence.addStarter(ctx, unitId))).toMatch(/already has a starting sequence/);
    expect(await refused(base, (ctx) => void sequence.addStep(ctx, { unit: unitId, title: "Broken", text: "Hold {nothing.setpoint" }))).toMatch(/clos/);
  });

  it("a field test needs its witness, and never comes from the simulation", async () => {
    const test = (await review(base)).tests.find((t) => t.key === "fan_failure")!;
    const spec = { unit: unitId, test: test.key, basis: test.basis, witness: "Example technician", date: "2026-12-18", result: "pass" as const, observation: "Fixture result." };
    expect(await refused(base, (ctx) => void sequence.recordTest(ctx, { ...spec, witness: " " }))).toMatch(/witness/);
    const saved = await run(base, (ctx) => void sequence.recordTest(ctx, spec));
    expect((await review(saved)).tests.find((t) => t.key === "fan_failure")).toMatchObject({ status: "pass", simulated: null });
    const changed = await run(saved, (ctx) => {
      const step = sequence.review(ctx, unitId).steps.find((s) => s.starter === "supply_fan")!;
      sequence.setStep(ctx, step.id, { text: "Run the fan and prove it at {sfp.tag}." });
    });
    expect((await review(changed)).tests.find((t) => t.key === "fan_failure")?.status).toBe("retest");
  });
});
