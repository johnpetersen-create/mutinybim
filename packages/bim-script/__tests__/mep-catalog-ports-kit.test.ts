// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The parts a pipe or conduit run needs on the way: a drain and a heater whose
 * type came without pipe ports (#294, #320), a balancing valve (#321), roof
 * overflow through a wall (#322), hangers with their rods (#323), conduit
 * boxes (#324) and a 4 in. RPZ (#325).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, openingBottomOffsetMm, openingSillMm, builtinPartType, DEFAULT_SETTINGS, executeCommand, resolveConnectors, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { activeLintRules, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, electrical, equipment, parts, plumbing, routes, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

const { mm, in: inch, ft } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

function build(commands: readonly Command[] = []): ModelState {
  const empty: ModelState = { modelId: "mep-catalog", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const levels: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
  ];
  return apply(empty, [...levels, ...commands]);
}
function apply(model: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
    const r = executeCommand(m, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.model;
  }, model));
}
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const before = JSON.stringify(model);
  const script = defineScript({ kind: "route", reads: { all: true }, parameters: {}, run(ctx) { body(ctx); ctx.report("done", true); } });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "mep-catalog" });
  expect(JSON.stringify(model)).toBe(before);
  return out.kind === "edits" ? apply(model, out.batches.flatMap((b) => b.commands)) : model;
}
/** The whole script is refused, so nothing of it is saved. */
const refused = (model: ModelState, body: (ctx: ScriptContext) => void) => expect(run(model, body)).rejects;

const segments = (m: ModelState, systemId?: string) => Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment" && (!systemId || e.systemId === systemId));
const fittings = (m: ModelState) => Object.values(m.elements).filter((e): e is RunFitting => e.kind === "run_fitting");
const partOf = (m: ModelState, id: string) => {
  const p = m.elements[id];
  if (p?.kind !== "part") throw new Error(`no part ${id}`);
  return p;
};
const linkOf = (m: ModelState, partId: string, port: string) => partOf(m, partId).links?.[port]?.elementId ?? null;
const errors = (m: ModelState, rule: RegExp) => {
  const engine = new LintEngine(activeLintRules());
  engine.build(m);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).filter((f) => f.severity === "error" && rule.test(f.rule)).map((f) => `${f.rule}: ${f.message}`);
};

/** A library type as an old model or a hand-written script might hold it: without the ports named. */
function without(typeId: string, ports: readonly string[], as: Partial<PartTypeDefinition> = {}): PartTypeDefinition {
  const definition = builtinPartType(typeId)?.definition;
  if (!definition) throw new Error(typeId);
  return { ...definition, ...as, connectors: definition.connectors.filter((c) => !ports.includes(c.id)) };
}

describe("ports a type came without", () => {
  const DRAINS = [["builtin:plumbing-roof-drain@1", "st-1"], ["builtin:plumbing-overflow-roof-drain@1", "st-2"]] as const;
  const place = (typeId: string, partType: PartTypeDefinition, rotationDeg = 0): Command =>
    ({ type: "place_part", partId: "p1", typeId, partType, levelId: "L2", position: { x: 5000, y: 5000 }, rotationDeg, mark: "P-1" });

  it.each(DRAINS)("%s joins a leader exactly at its outlet, square to it, and refuses domestic water (#294)", async (type, system) => {
    const leader = (ctx: ScriptContext, kind: string) => {
      const drain = equipment.place(ctx, { level: "L2", type, at: at(5000, 5000), rotationDeg: 37, id: "rd" });
      routes.along(ctx, { level: "L2", domain: "pipe", size: routes.pipe(inch(4), "cast_iron"), system: { id: system, kind, name: "Leader" }, from: drain.connector("out"), height: mm(-1200), points: [{ ...at(5000, 5000) }, { ...at(8000, 5000) }] });
    };
    const m = await run(build(), (ctx) => leader(ctx, "storm"));
    const first = m.elements[linkOf(m, "rd", "out") ?? ""];
    expect(first?.kind).toBe("run_segment");
    if (first?.kind !== "run_segment") return;
    expect(Math.min(...[first.start, first.end].map((p) => Math.hypot(p.x - 5000, p.y - 5000, p.z)))).toBeLessThan(0.01);
    await refused(build(), (ctx) => leader(ctx, "domestic_cold_water")).toThrow();
  });

  it("gives a drain type with no outlet one, on the drain already placed and turned (#294)", async () => {
    const type = without("builtin:plumbing-roof-drain@1", ["out"]);
    const model = build([place("project:roof-drain", type, 90)]);
    const route = (ctx: ScriptContext) => routes.along(ctx, {
      level: "L2", domain: "pipe", size: routes.pipe(inch(4), "cast_iron"), system: { id: "st-1", kind: "storm", name: "Storm" },
      from: { kind: "part", partId: "p1", connectorId: "out" }, height: mm(-1200), points: [at(5030, 5000), at(5030, 8000)],
    });
    await refused(model, (ctx) => { route(ctx); }).toThrow();
    const after = await run(model, (ctx) => {
      expect(parts.addConnectors(ctx, "P-1", [{ id: "out", label: "Storm outlet", domain: "pipe", systemKind: "storm", shape: "round", diameter: inch(4), at: [mm(0), mm(-30), mm(-50)], facing: "bottom", flowDirection: "out" }]))
        .toEqual({ typeId: "project:roof-drain", connectors: ["out"] });
      route(ctx);
    });
    // Turned 90°, a port 30 mm toward -y stands 30 mm toward +x.
    const seg = after.elements[linkOf(after, "p1", "out") ?? ""];
    if (seg?.kind !== "run_segment") throw new Error("not joined");
    const end = [seg.start, seg.end].find((p) => p.z > -100);
    expect(end).toMatchObject({ x: expect.closeTo(5030, 3), y: expect.closeTo(5000, 3), z: expect.closeTo(-50, 3) });
    const stored = after.elements["project:roof-drain"];
    if (stored?.kind !== "part_type") throw new Error("no type");
    expect({ ...stored.definition, connectors: [] }).toEqual({ ...(model.elements["project:roof-drain"] as typeof stored).definition, connectors: [] });
  });

  it("brings a stale library type its own ports with refreshBuiltins full, not by default (#294, #320)", async () => {
    const id = "builtin:plumbing-water-heater-tank@1";
    const model = build([place(id, without(id, ["cw", "hw"]))]);
    const ports = (m: ModelState) => {
      const t = m.elements[id];
      return t?.kind === "part_type" ? t.definition.connectors.map((c) => c.id) : [];
    };
    expect(ports(model)).not.toContain("hw");
    expect(ports(await run(model, (ctx) => { parts.refreshBuiltins(ctx); }))).not.toContain("hw");
    expect(ports(await run(model, (ctx) => { parts.refreshBuiltins(ctx, { mode: "full" }); }))).toEqual(expect.arrayContaining(["cw", "hw"]));
  });

  const heater = () => without("builtin:plumbing-water-heater-tank@1", ["cw", "hw", "g", "flue", "tp", "tp_relief", "drain", "condensate", "intake"], { familyName: "Commercial water heater" });
  const HW = { id: "hw", label: "Hot water", domain: "pipe", systemKind: "domestic_hot_water", shape: "round", diameter: inch(2), at: [mm(150), mm(0), mm(1800)], facing: "top", flowDirection: "out" } as const;
  const CW = { ...HW, id: "cw", label: "Cold water", systemKind: "domestic_cold_water", at: [mm(-150), mm(0), mm(1800)], flowDirection: "in" } as const;
  const riser = (ctx: ScriptContext, port: string, kind: string, x: number, y: number) => routes.along(ctx, {
    level: "L2", domain: "pipe", size: routes.pipe(inch(2), "copper"), system: { id: `sys-${port}`, kind, name: port }, from: { kind: "part", partId: "p1", connectorId: port }, height: mm(2600), points: [at(x, y), at(x + 3000, y)],
  });

  it("gives a power-only heater hot and cold ports and keeps its power as it was (#320)", async () => {
    const model = build([place("sg:heater@2", heater(), 90)]);
    const power = heater().connectors.filter((c) => c.domain === "electrical");
    const after = await run(model, (ctx) => {
      parts.addConnectors(ctx, "sg:heater@2", [HW, CW]);
      riser(ctx, "hw", "domestic_hot_water", 5000, 5150);
      riser(ctx, "cw", "domestic_cold_water", 5000, 4850);
    });
    const type = after.elements["sg:heater@2"];
    if (type?.kind !== "part_type") throw new Error("no type");
    expect(type.definition.connectors.filter((c) => c.domain === "electrical")).toEqual(power);
    expect(after.elements[linkOf(after, "p1", "hw") ?? ""]).toMatchObject({ kind: "run_segment", systemId: "sys-hw" });
    expect(after.elements[linkOf(after, "p1", "cw") ?? ""]).toMatchObject({ kind: "run_segment", systemId: "sys-cw" });
    // Hot water can't leave through the cold inlet, and a port the type has is never changed.
    await refused(model, (ctx) => { parts.addConnectors(ctx, "sg:heater@2", [HW, CW]); riser(ctx, "cw", "natural_gas", 5000, 4850); }).toThrow();
    await refused(after, (ctx) => { parts.addConnectors(ctx, "sg:heater@2", [HW]); }).toThrow(/already has a port "hw"/);
    await refused(model, (ctx) => { parts.addConnectors(ctx, "sg:heater@2", [HW, HW]); }).toThrow(/already has a port "hw"/);
    await refused(model, (ctx) => { parts.addConnectors(ctx, "sg:nothing", [HW]); }).toThrow(/was not found/);
    await refused(model, (ctx) => { parts.addConnectors(ctx, "sg:heater@2", []); }).toThrow(/at least one/);
  });
});

describe("a balancing valve (#321)", () => {
  const pipe = (ctx: ScriptContext, kind = "domestic_hot_water_return", size = 0.75) => routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(size), kind === "natural_gas" ? "steel" : "copper"), system: { id: "s", kind, name: "S" }, height: mm(2700), points: [at(0, 0), at(6000, 0)] });
  it("is stored as itself, on the pipe, and is refused where it can't go", async () => {
    const m = await run(build(), (ctx) => {
      const r = pipe(ctx);
      expect(plumbing.placeAccessory(ctx, { segment: r.segment(1), kind: "balancing_valve", at: ft(6), id: "cbv" }).family).toBe("pipe.valve.balancing");
      plumbing.placeAccessory(ctx, { segment: r.segment(1), kind: "ball_valve", at: ft(12), id: "bv" });
    });
    const [seg] = segments(m);
    expect(m.elements.cbv).toMatchObject({ kind: "run_fitting", family: "pipe.valve.balancing", host: { segmentId: seg?.id } });
    expect(m.elements.bv).toMatchObject({ family: "pipe.valve.ball" });
    await refused(build(), (ctx) => { plumbing.placeAccessory(ctx, { segment: pipe(ctx, "natural_gas").segment(1), kind: "balancing_valve" }); }).toThrow();
    await refused(build(), (ctx) => { plumbing.placeAccessory(ctx, { segment: pipe(ctx, undefined, 6).segment(1), kind: "balancing_valve" }); }).toThrow();
  });
  it("doesn't blame an add-on that is on for a family it doesn't have", async () => {
    const attempt = run(build(), (ctx) => { plumbing.placeAccessory(ctx, { segment: pipe(ctx).segment(1), family: "pipe.valve.nonesuch" }); });
    await expect(attempt).rejects.toThrow(/nonesuch/);
    await expect(attempt).rejects.not.toThrow(/isn't loaded here/);
  });
});

describe("a 4 in. RPZ (#325)", () => {
  const service = (ctx: ScriptContext, size: number) => routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(size), "copper"), system: { id: "cw", kind: "domestic_cold_water", name: "Service" }, height: mm(700), points: [at(0, 0), at(6000, 0)] });
  it("goes on a 4 in. copper service at 4 in., and 2 in. keeps the part it had", async () => {
    const m = await run(build(), (ctx) => {
      const r = plumbing.placeAccessory(ctx, { segment: service(ctx, 4).segment(1), kind: "rpz", at: mm(3000), id: "bfp" });
      expect(r.partTypeId).toBe("builtin:plumbing-rpz-zurn-wilkins-375-4-in-nrs-flanged@1");
    });
    expect(segments(m).map((s) => s.size)).toEqual([{ shape: "pipe", nominalMm: 101.6, material: "copper" }, { shape: "pipe", nominalMm: 101.6, material: "copper" }]);
    expect(linkOf(m, "bfp-part", "in")).not.toBeNull();
    expect(linkOf(m, "bfp-part", "out")).not.toBeNull();
    // BF-375: 956 mm face to face.
    const gap = segments(m).flatMap((s) => [s.start.x, s.end.x]).sort((a, b) => a - b);
    expect((gap[2] ?? 0) - (gap[1] ?? 0)).toBeCloseTo(956, 1);
    expect(errors(m, /connector/)).toEqual([]);
    await run(build(), (ctx) => {
      expect(plumbing.placeAccessory(ctx, { segment: service(ctx, 2).segment(1), kind: "rpz", at: mm(3000) }).partTypeId).toBe("builtin:plumbing-rpz@1");
    });
  });
  it("never puts a 2 in. device on a 4 in. service, or a 4 in. one on 3 in.", async () => {
    await refused(build(), (ctx) => { plumbing.placeAccessory(ctx, { segment: service(ctx, 4).segment(1), partTypeId: "builtin:plumbing-rpz@1", at: mm(3000) }); }).toThrow(/doesn't take a 4" copper run/);
    await refused(build(), (ctx) => { plumbing.placeAccessory(ctx, { segment: service(ctx, 3).segment(1), kind: "rpz", at: mm(3000) }); }).toThrow(/doesn't take a 3" copper run/);
  });
});

describe("roof overflow through a wall (#322)", () => {
  const parapet = (ctx: ScriptContext) => building.wall(ctx, { level: "L2", from: at(0, 0), to: at(10_000, 0), thickness: mm(250), height: mm(1100), id: "w" });
  const spec = { level: "L2", wall: "w-1", along: mm(4000), outside: at(4000, -3000), height: mm(150) } as const;
  it.each([[-3000, -1], [3000, 1]])("a scupper drains outside the wall into a leader (outside at y %d)", async (y, sign) => {
    const m = await run(build(), (ctx) => {
      parapet(ctx);
      const s = plumbing.placeRoofScupper(ctx, { ...spec, outside: at(4000, y), id: "sc", mark: "OS-1" });
      expect(s.leader.connectorId).toBe("out");
      routes.along(ctx, { level: "L2", domain: "pipe", size: routes.pipe(inch(4), "cast_iron"), system: { id: "ov", kind: "storm", name: "Overflow" }, from: s.leader, height: mm(-2500), points: [at(4000, sign * (125 + 101.6)), at(7000, sign * (125 + 101.6))] });
    });
    const part = partOf(m, "sc");
    expect(part.values.wall_depth).toBe(250);
    expect(part.position.y).toBeCloseTo(sign * 125, 3);
    expect(m.elements["sc-opening"]).toMatchObject({ kind: "opening", hostId: "w-1" });
    expect(m.elements[linkOf(m, "sc", "out") ?? ""]).toMatchObject({ kind: "run_segment", systemId: "ov" });
    expect(errors(m, /clash\.hard|connector/)).toEqual([]);
  });
  it("cuts the scupper and nozzle at the placed elevation through a wall based one level lower", async () => {
    const m = await run(build(), (ctx) => {
      const wall = building.wall(ctx, { level: "L1", from: at(0, 0), to: at(10_000, 0), thickness: mm(250), height: mm(6000), base: { offset: mm(-600) } });
      plumbing.placeRoofScupper(ctx, { ...spec, wall, id: "sc" });
      plumbing.placeRoofScupper(ctx, { ...spec, wall, along: mm(7000), kind: "nozzle", height: mm(500), id: "nz" });
    });
    const sc = m.elements["sc-opening"], nz = m.elements["nz-opening"];
    if (sc?.kind !== "opening" || nz?.kind !== "opening") throw new Error("Missing wall cuts");
    // L2 is 4000 mm above L1. The scupper has a 3 mm lining. The nozzle is centred.
    expect(partOf(m, "sc").offsetMm).toBe(150);
    expect(partOf(m, "nz").offsetMm).toBe(500);
    expect(openingBottomOffsetMm(sc, m.elements)).toBe(4147);
    expect(openingSillMm(sc, m.elements)).toBe(4747);
    expect(openingBottomOffsetMm(nz, m.elements) + nz.height / 2).toBeCloseTo(4500, 2);
    await refused(build(), (ctx) => {
      const wall = building.wall(ctx, { level: "L1", from: at(0, 0), to: at(10_000, 0), thickness: mm(250), height: mm(3600) });
      plumbing.placeRoofScupper(ctx, { ...spec, wall, id: "sc" });
    }).toThrow(/head would be/);
  });
  it("a nozzle ends an indoor leader at the inside face", async () => {
    const m = await run(build(), (ctx) => {
      parapet(ctx);
      const n = plumbing.placeRoofScupper(ctx, { ...spec, kind: "nozzle", height: mm(500), id: "nz" });
      routes.along(ctx, { level: "L2", domain: "pipe", size: routes.pipe(inch(4), "cast_iron"), system: { id: "ov", kind: "storm", name: "Overflow" }, to: n.leader, points: [at(4000, 3000), at(4000, 125)] });
    });
    const seg = m.elements[linkOf(m, "nz", "in") ?? ""];
    if (seg?.kind !== "run_segment") throw new Error("not joined");
    expect(Math.min(seg.start.y, seg.end.y)).toBeCloseTo(125, 1);
  });
  it("a nozzle takes a connection and projection of its own, and its hole fits (#447)", async () => {
    const five = 5 * 25.4;
    const m = await run(build(), (ctx) => {
      parapet(ctx);
      const n = plumbing.placeRoofScupper(ctx, { ...spec, kind: "nozzle", height: mm(500), id: "nz", connection: inch(5), projection: inch(8) });
      routes.along(ctx, { level: "L2", domain: "pipe", size: routes.pipe(inch(5), "cast_iron"), system: { id: "ov", kind: "storm", name: "Overflow" }, to: n.leader, points: [at(4000, 3000), at(4000, 125)] });
    });
    expect(partOf(m, "nz").values).toMatchObject({ own_connection_size: five, own_projection: 8 * 25.4 });
    expect(m.elements[linkOf(m, "nz", "in") ?? ""]).toMatchObject({ kind: "run_segment", size: { nominalMm: five } });
    expect(m.elements["nz-opening"]).toMatchObject({ width: expect.closeTo(five + 12, 3) });
    const tries: Array<[object, RegExp]> = [[{ kind: "scupper", connection: inch(5) }, /no connection of its own per placement/], [{ kind: "nozzle", type: "builtin:overflow-downspout-nozzle@1", connection: inch(5) }, /Use builtin:overflow-downspout-nozzle@2/], [{ kind: "nozzle", connection: inch(0) }, /more than zero/]];
    for (const [over, why] of tries) await refused(build(), (ctx) => { parapet(ctx); plumbing.placeRoofScupper(ctx, { ...spec, height: mm(500), ...over }); }).toThrow(why);
  });
  it("is refused off the wall, over its top, on something else, and changes nothing", async () => {
    const tries: Array<[object, RegExp]> = [[{ along: mm(20_000) }, /isn't on w-1/], [{ height: mm(1050) }, /./], [{ wall: "nope" }, /not a wall/], [{ type: "builtin:plumbing-rpz@1" }, /no wall_depth/]];
    for (const [over, why] of tries) await refused(build(), (ctx) => { parapet(ctx); plumbing.placeRoofScupper(ctx, { ...spec, ...over }); }).toThrow(why);
  });
});

describe("hangers with rods (#323)", () => {
  const slab = (ctx: ScriptContext, id = "deck", elevation?: number) => building.floor(ctx, { level: "L2", points: [at(-2000, -2000), at(12_000, -2000), at(12_000, 4000), at(-2000, 4000)], thickness: mm(200), id, ...(elevation ? { offset: mm(elevation) } : {}) } as Parameters<typeof building.floor>[1]);
  const main = (ctx: ScriptContext, size = 4) => routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(size), "copper"), system: { id: "cw", kind: "domestic_cold_water", name: "CW" }, height: mm(2700), points: [at(0, 0), at(6000, 0)] });
  const rodTop = (m: ModelState, id: string) => {
    const p = partOf(m, id);
    const t = m.elements[p.typeId];
    if (t?.kind !== "part_type") throw new Error("no type");
    return p.offsetMm + Number(t.definition.typeValues.rod_base) + Number(p.values.rod_length);
  };
  it("reaches the slab above, takes a length, and follows the slab when asked again", async () => {
    const m = await run(build(), (ctx) => {
      slab(ctx);
      const pipe = main(ctx).segment(1);
      expect(routes.placeHanger(ctx, { segment: pipe, at: mm(1500), rods: "to_structure", id: "h1" }).typeId).toBe("builtin:hanger-clevis-4@1");
      routes.placeHanger(ctx, { segment: pipe, at: mm(3000), type: "builtin:hanger-trapeze-24@1", rods: "to_structure", id: "h2" });
      routes.placeHanger(ctx, { segment: pipe, at: mm(4500), type: "builtin:hanger-strut-single@1", rods: mm(700), id: "h3" });
    });
    expect(rodTop(m, "h1")).toBeCloseTo(3800, 0);
    expect(rodTop(m, "h2")).toBeCloseTo(3800, 0);
    expect(partOf(m, "h3").values.rod_length).toBe(700);
    expect(partOf(m, "h2")).toMatchObject({ rotationDeg: 90, supportedRunId: segments(m)[0]?.id });
    // The trapeze carries the underside of the pipe, the clevis its centreline.
    expect(partOf(m, "h1").offsetMm).toBeCloseTo(2700, 1);
    expect(partOf(m, "h2").offsetMm).toBeCloseTo(2700 - (4.125 * 25.4) / 2, 1);
    const edited = await run(m, (ctx) => { routes.setRodLength(ctx, { hangers: ["h1", "h2"], rods: mm(500) }); });
    expect([partOf(edited, "h1").values.rod_length, partOf(edited, "h2").values.rod_length, partOf(edited, "h3").values.rod_length]).toEqual([500, 500, 700]);
    const again = await run(edited, (ctx) => { routes.setRodLength(ctx, { hangers: "h1", rods: "to_structure" }); });
    expect(rodTop(again, "h1")).toBeCloseTo(3800, 0);
    expect(segments(again)).toEqual(segments(m));
  });
  it("refuses a bad length, nothing above, a riser and a hanger too small", async () => {
    const on = (over: object, extra?: (ctx: ScriptContext) => void) => refused(build(), (ctx) => { extra?.(ctx); routes.placeHanger(ctx, { segment: main(ctx).segment(1), at: mm(1500), rods: mm(600), ...over }); });
    await on({ rods: mm(10) }).toThrow(/shorter than/);
    await on({ rods: mm(9000) }).toThrow(/longer than/);
    await on({ rods: "to_structure" }).toThrow(/nothing to hang from/);
    await on({ at: mm(7000) }).toThrow(/isn't on/);
    await on({ type: "builtin:hanger-clevis-2@1" }).toThrow(/too small/);
    await on({ type: "builtin:plumbing-rpz@1" }).toThrow(/no adjustable rods/);
    await refused(build(), (ctx) => {
      const r = routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(2), "copper"), system: { id: "cw", kind: "domestic_cold_water", name: "CW" }, height: mm(500), points: [at(0, 0), { ...at(0, 0), height: mm(3000) }] });
      routes.placeHanger(ctx, { segment: r.segment(1), rods: mm(600) });
    }).toThrow(/too steep/);
    // One of several hangers out of range: none changes.
    const m = await run(build(), (ctx) => { const s = main(ctx).segment(1); routes.placeHanger(ctx, { segment: s, at: mm(1500), rods: mm(600), id: "h1" }); });
    await refused(m, (ctx) => { routes.setRodLength(ctx, { hangers: ["h1", "nope"], rods: mm(500) }); }).toThrow(/not a placed part/);
  });
});

describe("conduit boxes (#324)", () => {
  const conduit = (ctx: ScriptContext, points: readonly { x: ReturnType<typeof mm>; y: ReturnType<typeof mm> }[], over: object = {}) => routes.along(ctx, { level: "L1", domain: "conduit", size: routes.conduit(inch(2), "emt"), system: { id: "pw", kind: "power", name: "Feeder" }, height: mm(3000), points, ...over });
  // Four 90° turns.
  const ZIGZAG = [at(0, 0), at(6000, 0), at(6000, 6000), at(16_000, 6000), at(16_000, 12_000), at(22_000, 12_000)];
  it("counts bends from zero again past a box, and still refuses more than 360° without one", async () => {
    const more = [...ZIGZAG, at(22_000, 18_000)];
    await refused(build(), (ctx) => { conduit(ctx, more); }).toThrow(/450° in all, more than 360°/);
    const m = await run(build(), (ctx) => {
      const run1 = conduit(ctx, ZIGZAG);
      const box = electrical.placeConduitBox(ctx, { segment: run1.segment(3), at: mm(5000), id: "pb", mark: "PB-1" });
      expect(box.typeId).toBe("builtin:conduit-pull-box-200@1");
      const tail = run1.segment(5);
      conduit(ctx, [at(22_000, 12_000), at(22_000, 18_000)], { from: routes.atRunEnd(tail, "end"), turnAtStart: true });
    });
    expect(linkOf(m, "pb-part", "a")).not.toBeNull();
    expect(linkOf(m, "pb-part", "b")).not.toBeNull();
    expect(fittings(m).filter((f) => f.fittingType === "elbow")).toHaveLength(5);
    const lengths = segments(m).filter((s) => [linkOf(m, "pb-part", "a"), linkOf(m, "pb-part", "b")].includes(s.id));
    expect(lengths).toHaveLength(2);
  });
  it("splits a run at a spare hub, where a tee is still refused", async () => {
    const m = await run(build(), (ctx) => {
      const box = electrical.placeConduitBox(ctx, { segment: conduit(ctx, [at(0, 0), at(8000, 0)]).segment(1), id: "pb" });
      conduit(ctx, [at(4000, 229), at(4000, 5000)], { from: box.connector("d") });
      expect(ctx.model.get(box.after).kind).toBe("run_segment");
    });
    expect(Object.keys(partOf(m, "pb-part").links ?? {}).sort()).toEqual(["a", "b", "d"]);
    await refused(build(), (ctx) => {
      const r = conduit(ctx, [at(0, 0), at(8000, 0)]);
      routes.branch(ctx, { trunk: r.segment(1), level: "L1", domain: "conduit", size: routes.conduit(inch(2), "emt"), system: { id: "pw", kind: "power", name: "Feeder" }, height: mm(3000), points: [at(4000, 0), at(4000, 5000)] });
    }).toThrow();
  });
  it("refuses pipe, a size its hubs aren't, no room, and a pipe on a hub", async () => {
    await refused(build(), (ctx) => { electrical.placeConduitBox(ctx, { segment: conduit(ctx, [at(0, 0), at(8000, 0)]).segment(1), type: "builtin:conduit-pull-box-300@1" }); }).toThrow(/doesn't take a 2"/);
    await refused(build(), (ctx) => { electrical.placeConduitBox(ctx, { segment: conduit(ctx, [at(0, 0), at(8000, 0)]).segment(1), kind: "junction" }); }).toThrow(/no junction box/);
    await refused(build(), (ctx) => { electrical.placeConduitBox(ctx, { segment: conduit(ctx, [at(0, 0), at(8000, 0)]).segment(1), at: mm(100) }); }).toThrow(/too short there/);
    await refused(build(), (ctx) => {
      const r = routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(2), "copper"), system: { id: "cw", kind: "domestic_cold_water", name: "CW" }, height: mm(3000), points: [at(0, 0), at(8000, 0)] });
      electrical.placeConduitBox(ctx, { segment: r.segment(1) });
    }).toThrow(/not a conduit/);
  });
  it("covers every library box: eight times the trade size between opposite pull box hubs", () => {
    for (const size of ["125", "150", "200", "250", "300", "400"]) {
      const d = builtinPartType(`builtin:conduit-pull-box-${size}@1`)?.definition;
      if (!d) throw new Error(size);
      const [a, b] = resolveConnectors(d);
      expect((b?.position[0] ?? 0) - (a?.position[0] ?? 0)).toBeGreaterThanOrEqual(8 * (a?.diameter ?? Infinity));
    }
  });
});
