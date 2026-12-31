/**
 * @jest-environment node
 *
 * #447: one overflow nozzle can state its own connection and projection. A 5 in. leader joins a nozzle set to 5 in.
 * without editing the type; every other nozzle of that type, and a nozzle placed before, stay as they were.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, builtinPartType, commandSchema, executeCommand, paramValue, planCommit, resolveConnectors, withUpgradePolicy, type Changeset, type Command, type ModelState, type PartInstance } from "@permitzip/bim-kernel";

installFirstPartyAddOns();

const IN = 25.4;
const V2 = "builtin:overflow-downspout-nozzle@2";
const V1 = "builtin:overflow-downspout-nozzle@1";
const definition = (id: string) => {
  const entry = builtinPartType(id);
  if (!entry) throw new Error(`no ${id}`);
  return entry.definition;
};
const attempt = (model: ModelState, c: unknown) => withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(c)));
const run = (model: ModelState, ...commands: unknown[]): ModelState => commands.reduce<ModelState>((m, c) => {
  const r = attempt(m, c);
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, model);
const nozzle = (partId: string, x: number, values: Record<string, number> = {}, typeId = V2) => ({
  type: "place_part", partId, typeId, partType: definition(typeId), levelId: "L1", position: { x, y: 0 }, offsetMm: 3000, rotationDeg: 0, mark: partId, values: { wall_depth: 250, ...values },
});
const leader = (partId: string, x: number, inches: number) => ({
  type: "route_run", idPrefix: `lead-${partId}`, levelId: "L1", domain: "pipe", insulation: null, size: { shape: "pipe", nominalMm: Math.round(inches * 254) / 10, material: "cast_iron" },
  system: { id: "st", kind: "storm", name: "Overflow" }, to: { kind: "part", partId, connectorId: "in" }, points: [{ x, y: -3000 }, { x, y: -250 }],
});
const base = () => run({ modelId: "m447", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
const part = (m: ModelState, id: string): PartInstance => {
  const el = m.elements[id];
  if (el?.kind !== "part") throw new Error(`no part ${id}`);
  return el;
};
const typeOf = (m: ModelState, id: string) => {
  const t = m.elements[part(m, id).typeId];
  if (t?.kind !== "part_type") throw new Error("no type");
  return t.definition;
};
/** What a nozzle is, read four ways: its port, the value printed, its mouth and how far it stands out. */
const read = (m: ModelState, id: string) => {
  const def = typeOf(m, id);
  const { values } = part(m, id);
  const mouth = def.geometry[2];
  if (mouth?.kind !== "cylinder") throw new Error("no mouth");
  const port = resolveConnectors(def, values)[0]?.diameter;
  return { port, used: paramValue(def, values, "nozzle_connection"), out: paramValue(def, values, "nozzle_projection") };
};

it("joins a 5 in. leader to a nozzle set to 5 in. and leaves the type and the next nozzle alone", () => {
  let m = run(base(), nozzle("a", 0, { own_connection_size: 5 * IN, own_projection: 6 * IN }), nozzle("b", 3000));
  const type = typeOf(m, "a");
  m = run(m, leader("a", 0, 5), leader("b", 3000, 4));
  expect(part(m, "a").links).toHaveProperty("in");
  expect(read(m, "a")).toEqual({ port: 5 * IN, used: 5 * IN, out: 6 * IN });
  expect(read(m, "b")).toEqual({ port: 4 * IN, used: 4 * IN, out: 4 * IN });
  expect(typeOf(m, "a")).toEqual(type);
  // Saved and opened again it reads the same.
  expect(read(JSON.parse(JSON.stringify(m)) as ModelState, "a")).toEqual(read(m, "a"));
});

it("still refuses a 5 in. leader on a 4 in. nozzle, and never joins two sizes without a fitting", () => {
  const m = run(base(), nozzle("a", 0, { own_connection_size: 5 * IN }), nozzle("b", 3000));
  const refused = attempt(m, leader("b", 3000, 5));
  expect(refused.ok ? "joined" : refused.error.message).toMatch(/4"/);
  // Smaller to larger, with the flow, takes a drawn increaser. That rule was there before.
  const up = run(m, leader("a", 0, 4));
  expect(Object.values(up.elements).filter((e) => e.kind === "run_fitting").map((e) => e.fittingType)).toEqual(["transition"]);
});

it("edits, clears and undoes one nozzle, and the type still sets the rest", () => {
  const m = run(base(), nozzle("a", 0), nozzle("b", 3000));
  const five = run(m, { type: "set_parameters", id: "a", scope: "instance", values: { own_connection_size: 5 * IN } });
  expect([read(five, "a").port, read(five, "b").port]).toEqual([5 * IN, 4 * IN]);
  const back = run(five, { type: "set_parameters", id: "a", scope: "instance", values: { own_connection_size: null } });
  expect(read(back, "a").port).toBe(4 * IN);
  const typed = run(five, { type: "set_parameters", id: "a", scope: "type", values: { connection_size: 3 * IN } });
  expect([read(typed, "a").port, read(typed, "b").port]).toEqual([5 * IN, 3 * IN]);

  // Undone, the nozzle is the type's again.
  const commit = (model: ModelState, command: Command, history: readonly Changeset[]) => {
    const d = withUpgradePolicy(() => true, () => planCommit(model, [], { idempotencyKey: command.type, baseRevision: model.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-12-30T00:00:00Z", history));
    if (!d.ok) throw new Error(d.error.message);
    return d;
  };
  const edit = commit(m, { type: "set_parameters", id: "a", scope: "instance", values: { own_connection_size: 5 * IN } }, []);
  expect(read(edit.model, "a").port).toBe(5 * IN);
  const undone = commit(edit.model, { type: "undo", revision: edit.changeset.revision }, [edit.changeset]);
  expect(read(undone.model, "a")).toEqual(read(m, "a"));
});

it("won't change the size under a leader that is already joined", () => {
  const m = run(base(), nozzle("a", 0), leader("a", 0, 4));
  const r = attempt(m, { type: "set_parameters", id: "a", scope: "instance", values: { own_connection_size: 5 * IN } });
  expect(r.ok ? "changed" : r.error.message).toMatch(/doesn't fit 4" cast iron/);
  const longer = run(m, { type: "set_parameters", id: "a", scope: "instance", values: { own_projection: 6 * IN } });
  expect(part(longer, "a").links).toEqual(part(m, "a").links);
});

it("keeps a nozzle placed before as it was, and moves it to the new type with its leader on", () => {
  const m = run(base(), nozzle("old", 0, {}, V1), leader("old", 0, 4), nozzle("new", 3000));
  const now = definition(V1);
  const next = definition(V2);
  const at = { wall_depth: 250 };
  expect(resolveConnectors(now, at)[0]).toEqual(resolveConnectors(next, at)[0]);
  const swapped = run(m, { type: "set_part_type", partIds: ["old"], typeId: V2, partType: definition(V2) });
  expect(part(swapped, "old").links).toEqual(part(m, "old").links);
  const refused = attempt(m, { type: "set_parameters", id: "old", scope: "instance", values: { own_connection_size: 5 * IN } });
  expect(refused.ok).toBe(false);
});
