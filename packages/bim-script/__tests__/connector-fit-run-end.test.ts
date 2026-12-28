/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, checks, defineScript, equipment, kitDeclarations, parts, routes, runScript, searchReference, sliceModel, units } from "../src";

beforeAll(() => installFirstPartyAddOns());

test("a fan connection search finds both the saved link and the alignment check", () => {
  const names = searchReference("check exhaust fan connection", 5).map((entry) => entry.name);
  expect(names).toEqual(expect.arrayContaining(["parts.connectorAt", "parts.connectorFit"]));
  expect(searchReference("check pipe end alignment", 1)[0]?.name).toBe("parts.connectorFit");
});

test("the generated declarations preserve the endpoint kinds on both sides of the check", () => {
  const declarations = kitDeclarations();
  expect(declarations).toContain('connector(connectorId: string): Extract<RouteEnd, { kind: "part" }>');
  expect(declarations).toContain('atRunEnd(elementId: string, port: "start" | "end" | string): Extract<RouteEnd, { kind: "run_end" }>');
  expect(declarations).toContain('readonly to: ConnectorOnPart | Extract<RouteEnd, { kind: "run_end" }>');
});

test.each(["duct", "pipe"] as const)("a rotated part can face a %s end and still be unconnected", async domain => {
  const model: ModelState = { modelId: "fit", revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const mm = units.mm;
      const high = building.level(ctx, { name: "High", elevation: mm(3000) });
      const low = building.level(ctx, { name: "Low", elevation: mm(0) });
      const body = parts.part("Synthetic unit", { type: "Turned unit", category: "mechanical_equipment" });
      body.box({ length: mm(200), width: mm(200), height: mm(200) });
      const systemKind = domain === "duct" ? "exhaust_air" : "domestic_cold_water";
      body.connector("front", { id: "in", label: "Inlet", domain, systemKind, shape: "round", diameter: units.in(2) });
      const unit = equipment.place(ctx, { level: high, type: "test-unit", definition: body.build(), at: { x: mm(0), y: mm(0) }, rotationDeg: 90 });
      // The inlet faces north at (0,100,3100). A separate run ends facing south there.
      const p = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
      const piece = (x: number, y: number, z: number) => routes.along(ctx, {
        level: low, domain, system: { id: "test-system", kind: systemKind },
        size: domain === "duct" ? routes.round(units.in(2)) : routes.pipe(units.in(2), "copper"),
        height: mm(z), points: [p(x, y), p(0, 100)],
      }).segment(1);
      const aligned = piece(0, 2100, 3100);
      const check = (id: string, port: string) => parts.connectorFit(ctx, {
        from: unit.connector("in"), to: routes.atRunEnd(id, port), facing: "opposed", within: mm(1), withinDeg: 1,
      });
      ctx.report("aligned", check(aligned, "end"));
      ctx.report("open", checks.openEnds(ctx, { ids: [unit.id, aligned] }).total);
      ctx.report("far end", check(aligned, "start"));
      ctx.report("lower", check(piece(0, 2100, 3040), "end"));
      ctx.report("sideways", check(piece(2000, 100, 3100), "end"));
      ctx.report("missing", check(aligned, "other"));
      // Runtime inputs can bypass the declaration. This reference is neither a
      // named part connector nor the tagged route end produced by atRunEnd.
      ctx.report("untagged", parts.connectorFit(ctx, {
        from: unit.connector("in"), to: { elementId: aligned, port: "end" } as ReturnType<typeof routes.atRunEnd>,
        facing: "opposed", within: mm(1), withinDeg: 1,
      }));
      ctx.report("wrong kind", check(unit.id, "in"));
    },
  });
  const out = await runScript(script, { slice: sliceModel(model, { all: true }, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: "fit" });
  expect(out.report).toMatchObject([
    { value: { result: "pass", offBy: units.mm(0), turnedDeg: 0, to: { elevation: units.mm(3100) } } },
    { value: 3 },
    { value: { result: "fail", offBy: units.mm(2000), turnedDeg: 180 } },
    { value: { result: "fail", offBy: units.mm(60), turnedDeg: 0 } },
    { value: { result: "fail", offBy: units.mm(0), turnedDeg: 90 } },
    { value: { result: "unknown" } },
    { value: { result: "unknown", reason: expect.stringContaining("routes.atRunEnd") } },
    { value: { result: "unknown" } },
  ]);
});
