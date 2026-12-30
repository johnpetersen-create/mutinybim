// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
/** The library's generator, transfer switch and transformers can be fed from and routed to (#355). */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, builtinPartType, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, equipment, parts, routes, runScript, sliceModel, units, type ScriptContext, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/emergency-source-route";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "sources-355", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const run = (script: ScriptDefinition): Promise<ScriptOutput> =>
  withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:sources-355" }));
const ft = units.ft, at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const script = (body: (ctx: ScriptContext, level: string) => void): ScriptDefinition =>
  defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: (ctx) => body(ctx, building.level(ctx, { name: "L", elevation: ft(0) })) });
const values = (out: ScriptOutput) => (out.report ?? []).map((r) => r.value);
const PORTS: Readonly<Record<string, readonly string[]>> = {
  "generator-150kw-480": ["output"], "ats-400-480": ["normal", "emergency", "load"],
  "transformer-45kva": ["primary", "secondary"], "transformer-75kva": ["primary", "secondary"], "transformer-112_5kva": ["primary", "secondary"],
};
const stub = (ctx: ScriptContext, level: string, id: string, partId: string, port: string, height: number) => {
  const c = parts.connectorAt(ctx, partId, port);
  routes.along(ctx, { id, level, domain: "conduit", system: { id: "sys", kind: "power", name: "Power" }, size: routes.conduit(units.in(1), "emt"), from: routes.atConnector(partId, port), height: ft(height), points: [{ x: ft(40), y: c.y }] });
};

it("runs its example: joined from the generator to the transformer, the unused sides open", async () => {
  expect(values(await run(example))).toEqual([{ "GEN-1 output": "joined", "ATS-1 normal": "open", "ATS-1 emergency": "joined", "ATS-1 load": "joined", "XFMR-1 primary": "joined", "XFMR-1 secondary": "open" }]);
});

it.each(Object.entries(PORTS))("%s takes a conduit on each side, at any turn", async (type, ports) => {
  for (const rotationDeg of [0, 90, 215]) {
    const out = await run(script((ctx, level) => {
      const part = equipment.place(ctx, { level, type: `builtin:${type}@2`, at: at(0, 0), rotationDeg, mark: "X" });
      ports.forEach((port, i) => { stub(ctx, level, `c${i}`, part.id, port, 10 + i); });
      ctx.report("joined", ports.map((port) => parts.connectorAt(ctx, part.id, port).joinedTo !== null));
    }));
    expect(values(out)[0]).toEqual(ports.map(() => true));
  }
});

it.each(Object.keys(PORTS))("%s keeps its size, ratings and symbol, and version 1 stays readable", (type) => {
  const before = builtinPartType(`builtin:${type}@1`)?.definition, after = builtinPartType(`builtin:${type}@2`)?.definition;
  if (!before || !after) throw new Error("missing");
  const { connectors: _a, description: _b, ...was } = before, { connectors: _c, description: _d, ...is } = after;
  expect(is).toEqual(was);
});

it("puts every connection on top of the case", () => {
  for (const type of Object.keys(PORTS)) {
    const def = builtinPartType(`builtin:${type}@2`)?.definition;
    const base = type.startsWith("ats") ? 300 : 0;
    for (const c of def?.connectors ?? []) expect(c.position[2]).toEqual(base ? { param: "height", add: base } : { param: "height" });
  }
});

it("offers version 2, and a placed version 1 takes it with its circuit kept", async () => {
  const out = await run(script((ctx, level) => {
    ctx.report("offered", ["generator", "transfer switch", "dry type transformer"].map((w) => parts.starterTypes(ctx, w).map((t) => t.id).filter((id) => /(kva|480)@\d+$/.test(id))));
    const gen = equipment.place(ctx, { level, type: "builtin:generator-150kw-480@1", at: at(0, 0), mark: "GEN-1" }), ats = equipment.place(ctx, { level, type: "builtin:ats-400-480@1", at: at(12, 0), mark: "ATS-1" });
    ctx.edit({ type: "create_service_link", linkId: "e", sourceId: gen.id, members: [{ elementId: ats.id, connector: "emergency" }], electrical: { ratingA: 100 } });
    equipment.changeType(ctx, { parts: gen.id, type: "builtin:generator-150kw-480@2" });
    equipment.changeType(ctx, { parts: ats.id, type: "builtin:ats-400-480@2" });
    stub(ctx, level, "g", gen.id, "output", 12); stub(ctx, level, "l", ats.id, "load", 13);
    const link = ctx.model.get("e");
    ctx.report("link", link?.kind === "service_link" ? link.members.map((m) => m.connector) : null);
  }));
  const report = (label: string) => (out.report ?? []).find((r) => r.label === label)?.value, offered = report("offered") as string[][], link = report("link");
  expect(offered.flat().filter((id) => id.endsWith("@1") && Object.keys(PORTS).some((p) => id.startsWith(`builtin:${p}@`)))).toEqual([]);
  expect(offered.flat()).toEqual(expect.arrayContaining(["builtin:generator-150kw-480@2", "builtin:ats-400-480@2"]));
  expect(link).toEqual(["emergency"]);
});

it("refuses a second conduit on a side, a pipe, and a source at another voltage", async () => {
  const gen = (ctx: ScriptContext, level: string) => equipment.place(ctx, { level, type: "builtin:generator-150kw-480@2", at: at(0, 0), mark: "GEN-1" });
  await expect(run(script((ctx, level) => { const g = gen(ctx, level); stub(ctx, level, "a", g.id, "output", 10); stub(ctx, level, "b", g.id, "output", 11); }))).rejects.toThrow(/already connected/);
  await expect(run(script((ctx, level) => {
    const g = gen(ctx, level);
    routes.along(ctx, { id: "p", level, domain: "pipe", system: { id: "w", kind: "domestic_cold_water", name: "CW" }, size: routes.pipe(units.in(1), "copper"), from: routes.atConnector(g.id, "output"), height: ft(10), points: [at(5, 0)] });
  }))).rejects.toThrow(/pipe/i);
  await expect(run(script((ctx, level) => {
    const g = gen(ctx, level), panel = equipment.place(ctx, { level, type: "builtin:panelboard-225-mcb@3", at: at(14, 0), mark: "L1" });
    ctx.edit({ type: "create_service_link", linkId: "c", sourceId: g.id, members: [{ elementId: panel.id }], electrical: { ratingA: 100 } });
  }))).rejects.toThrow(/can't feed it/);
});
