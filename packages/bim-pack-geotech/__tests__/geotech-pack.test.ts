/** @jest-environment node */
import { commandSchema, executeCommand, withUpgradePolicy } from "@permitzip/bim-kernel";
import { runPackConformance, runPackLint, withPackSet } from "@permitzip/bim-pack";
import { isPackRefusal, WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { defineScript, runScript, sliceModel } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { addOnPack, GEOTECH_COMMAND, GEOTECH_LINT, GEOTECH_PACK_READS, GEOTECH_READ, geotechKit, readBorings, type BoringsRead } from "../src";
import { LOG, M, SET, Site } from "./fixtures/site";

const commandSchemaIn = (command: object) => withPackSet(SET, () => commandSchema.parse(command));
const read = (id: string) => GEOTECH_PACK_READS.find((r) => r.id === id)!;

it("conforms to the add-on contract", () => {
  expect(runPackConformance(addOnPack).problems).toEqual([]);
});

it("builds each command through the script kit", () => {
  const place = geotechKit.placeBoring({ id: "b1", levelId: "L1", position: { x: 0, y: 0 }, log: LOG });
  const revise = geotechKit.reviseBoring({ id: "b1", log: LOG });
  expect([place.type, revise.type].sort()).toEqual(Object.values(GEOTECH_COMMAND).sort());
  withPackSet(SET, () => { for (const command of [place, revise]) expect(commandSchema.safeParse(command).success).toBe(true); });
});

describe("the borings read", () => {
  const site = new Site();
  site.boring();

  it("lists the borings of a whole model, or one of them", () => {
    withPackSet(SET, () => {
      expect((read(GEOTECH_READ.borings).run(site.model, {}, WHOLE_MODEL_READ_SCOPE) as BoringsRead).borings.map((b) => b.name)).toEqual(["B-1"]);
      expect(read(GEOTECH_READ.borings).run(site.model, { id: "nope" }, WHOLE_MODEL_READ_SCOPE)).toMatchObject({ refused: expect.stringContaining("nope") });
    });
  });

  it("refuses when it was given only some of the ground, rather than say there is none", () => {
    const some = { holdsAll: (kind: string) => kind !== "civil.grading_surface" };
    withPackSet(SET, () => {
      expect(read(GEOTECH_READ.borings).run(site.model, {}, some)).toMatchObject({ refused: expect.stringContaining("civil.grading_surface") });
      expect(isPackRefusal(read(GEOTECH_READ.borings).run(site.model, {}))).toBe(true);
    });
  });
});

it("flags a boring that can't be placed, and not one that can", () => {
  const site = new Site().datum("NAVD88", 95);
  site.boring({ collar: { elevation: 100, unit: "m", datum: "NGVD29" } });
  site.boring({ name: "B-2", collar: { elevation: 100, unit: "m", datum: "NAVD88" } }, { x: 9 * M, y: 0 }, "b2");
  const findings = runPackLint(site.model, SET).filter((f) => f.rule === GEOTECH_LINT.boringNotPlaced);
  expect(findings.map((f) => f.elementIds)).toEqual([["b1"]]);
  expect(findings[0]?.message).toMatch(/B-1.*NGVD29/);
});

it("reports two borings with one name, which undoing a rename can bring back", () => {
  const site = new Site();
  site.boring();
  const renamed = site.ok({ type: GEOTECH_COMMAND.reviseBoring, id: "b1", log: { ...LOG, name: "B-9" } });
  site.boring({}, { x: 9 * M, y: 0 }, "b2");
  const shared = () => runPackLint(site.model, SET).filter((f) => f.rule === GEOTECH_LINT.boringNameShared);
  expect(shared()).toEqual([]);
  site.ok({ type: "undo", revision: renamed });
  expect(shared()).toMatchObject([{ elementIds: ["b1", "b2"], message: expect.stringMatching(/2 borings are named B-1/) }]);
});

it("won't let a measurement be changed as a loose value", () => {
  const site = new Site();
  site.boring();
  expect(site.refusal({ type: "set_element_values", elementIds: ["b1"], values: { "geotech.total_depth": 4 } })).toMatch(/revise the boring/);
});

it("answers a script that declares the kinds it reads, and refuses one that leaves the ground out", async () => {
  const site = new Site();
  site.boring();
  site.grade(101);
  const ask = async (kinds: readonly string[]) => {
    const script = defineScript({
      kind: "check", reads: { kinds: [...kinds] }, parameters: {},
      run(ctx) { ctx.report("contacts", ctx.read<BoringsRead>(GEOTECH_READ.borings, {}).borings.flatMap((b) => b.contacts.map((c) => c.coverMm))); },
    });
    return runScript(script, { slice: withPackSet(SET, () => sliceModel(site.model, script.manifest.reads, [], SERVER_FEATURES)), values: {}, scriptHash: "sha256:geotech", packs: SET } as never);
  };
  expect((await ask(["geotech.boring", "civil.grading_surface", "site"])).report).toEqual([expect.objectContaining({ label: "contacts", value: [4000] })]);
  await expect(ask(["geotech.boring", "site"])).rejects.toThrow(/civil\.grading_surface/);
});

describe("a log written by a newer version", () => {
  const site = new Site();
  site.boring();
  const saved = site.model.elements["b1" as never] as unknown as { boring: typeof LOG };
  const newer = { ...saved.boring, drillRig: "Track rig", collar: { ...saved.boring.collar, accuracy: 0.01 }, layers: saved.boring.layers.map((l) => ({ ...l, colour: "grey" })), stopped: { reason: "casing_stuck" } };
  const model = { ...site.model, elements: { ...site.model.elements, b1: { ...saved, boring: newer } } } as unknown as typeof site.model;

  it("still reads, and keeps what this version doesn't know", () => {
    const read = withPackSet(SET, () => readBorings(model));
    expect(read.unreadable).toEqual([]);
    expect(read.borings).toMatchObject([{ name: "B-1", stopped: { reason: "casing_stuck" }, collar: { accuracy: 0.01 } }]);
  });

  it("is still refused in a command, where an unknown name is a mistake", () => {
    expect(site.refusal({ type: GEOTECH_COMMAND.reviseBoring, id: "b1", log: newer })).toMatch(/drillRig|casing_stuck|reason/);
  });

  it("isn't revised here, which would lose what this version doesn't know", () => {
    const ordinary = commandSchemaIn({ type: GEOTECH_COMMAND.reviseBoring, id: "b1", log: LOG });
    const revised = withPackSet(SET, () => withUpgradePolicy(() => true, () => executeCommand(model, ordinary)));
    expect(revised).toMatchObject({ ok: false, error: { message: expect.stringMatching(/B-1.*newer version.*drillRig/) } });
  });

  it("a stored log with a part missing says so", () => {
    const { layers: _gone, ...broken } = saved.boring;
    const bad = { ...site.model, elements: { ...site.model.elements, b1: { ...saved, boring: broken } } } as unknown as typeof site.model;
    expect(withPackSet(SET, () => readBorings(bad)).unreadable).toMatchObject([{ id: "b1", reason: expect.stringContaining("layers") }]);
  });
});
