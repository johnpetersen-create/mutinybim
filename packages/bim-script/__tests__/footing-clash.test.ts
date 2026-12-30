// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asElementId, asRevision, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checks, defineScript, routes, runScript, sliceModel, units, type ClashReport } from "../src";

it("finds services inside structural components and respects their offset, turn and missing thickness", async () => {
  installFirstPartyAddOns();
  const model: ModelState = {
    modelId: "footing-check", revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS,
    elements: { L1: { id: "L1", kind: "level", name: "Level 1", elevationMm: 3000, authoredRev: {}, version: 1 } as unknown as BimElement },
  };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const { mm } = units;
      const level = "L1";
      const xy = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
      const pad = { level, width: mm(1000), baseOffset: mm(-150), thickness: mm(400) };
      building.footing(ctx, { ...pad, id: "pad", at: xy(1500, 0) });
      const strip = { level, width: mm(3000), depth: mm(500), classId: "struct.footing", rotationDeg: 45 };
      building.footing(ctx, { ...strip, id: "turned", at: xy(5000, 0), thickness: mm(500) });
      building.footing(ctx, { ...strip, id: "unknown", at: xy(9000, 0) });
      for (const [id, z] of [["through", -450], ["below", -700]] as const) {
        routes.along(ctx, {
          id, level, domain: "duct", size: routes.round(mm(100)), height: mm(z),
          system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [xy(500, 0), xy(2500, 0)],
        });
      }
      // Two short pipes in the turned strip's bounding box. Only the first touches concrete.
      for (const [id, x, y] of [["inside", 5700, 700], ["corner", 5700, -700], ["no-body", 9000, 0]] as const) {
        routes.along(ctx, {
          id, level, domain: "pipe", size: routes.pipe(units.in(2), "copper"), height: mm(-250),
          system: { id: "dcw", kind: "domestic_cold_water", name: "Water" }, points: [xy(x - 300, y), xy(x + 300, y)],
        });
      }
      ctx.report("hard", checks.clashReport(ctx, { types: ["hard"], scope: "all", includeLinked: false }));
    },
  });
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  const result = await runScript(script, { slice, values: {}, scriptHash: "footing-clash" });
  expect(result.kind).toBe("edits");
  if (result.kind !== "edits") return;
  const report = result.report?.find(r => r.label === "hard")?.value as ClashReport;
  expect(report.findings?.map(f => [...f.elementIds].sort()).sort()).toEqual([["inside-s1", "turned"], ["pad", "through-s1"]]);
  expect(report.not_checked).toEqual([
    expect.objectContaining({
      type: "hard",
      rule: "clash-hard",
      count: 1,
      elementIds: ["unknown"],
    }),
  ]);
});

it("notes assumed 18 in. depth on unstated pad footing clashes and in not_checked for deeper clearances", async () => {
  installFirstPartyAddOns();
  const model: ModelState = {
    modelId: "assumed-pad-check", revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS,
    elements: { L1: { id: "L1", kind: "level", name: "Level 1", elevationMm: 3000, authoredRev: {}, version: 1 } as unknown as BimElement },
  };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const { mm } = units;
      const level = "L1";
      const xy = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
      // Pad with NO stated thickness falls back to 18 in. (457.2 mm) below level.
      building.footing(ctx, { id: "unstated-pad", level, at: xy(1500, 0), width: mm(1000), depth: mm(1000) });
      // Pad WITH stated thickness does not get an assumed-depth caveat.
      building.footing(ctx, { id: "stated-pad", level, at: xy(5000, 0), width: mm(1000), depth: mm(1000), thickness: mm(457.2) });
      // Duct through assumed depth (-200 mm) hits unstated-pad.
      routes.along(ctx, {
        id: "hit", level, domain: "duct", size: routes.round(mm(100)), height: mm(-200),
        system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [xy(500, 0), xy(2500, 0)],
      });
      // Pipe 20 in. (-508 mm) below clears the assumed 18 in. depth of unstated-pad-2.
      building.footing(ctx, { id: "unstated-pad-deep", level, at: xy(9000, 0), width: mm(1000), depth: mm(1000) });
      routes.along(ctx, {
        id: "deep-pipe", level, domain: "pipe", size: routes.pipe(units.in(2), "copper"), height: mm(-560),
        system: { id: "dcw", kind: "domestic_cold_water", name: "Water" }, points: [xy(8000, 0), xy(10000, 0)],
      });
      ctx.report("all", checks.clashReport(ctx, { types: ["hard"], scope: "all", includeLinked: false }));
      ctx.report("deep", checks.clashReport(ctx, { types: ["hard"], scope: "all", ids: ["unstated-pad-deep"], involving: true, includeLinked: false }));
      ctx.report("stated", checks.clashReport(ctx, { types: ["hard"], scope: "all", ids: ["stated-pad"], involving: true, includeLinked: false }));
    },
  });
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  const result = await runScript(script, { slice, values: {}, scriptHash: "assumed-pad" });
  expect(result.kind).toBe("edits");
  if (result.kind !== "edits") return;
  const all = result.report?.find(r => r.label === "all")?.value as ClashReport;
  expect(all.findings).toHaveLength(1);
  expect([...(all.findings?.[0]?.elementIds ?? [])].sort()).toEqual(["hit-s1", "unstated-pad"]);
  expect(all.findings?.[0]?.message).toMatch(/depth assumed at 18 in\.; no thickness stated/);
  expect(all.not_checked).toEqual([
    expect.objectContaining({
      type: "hard",
      rule: "clash-hard",
      count: 2,
      elementIds: ["unstated-pad", "unstated-pad-deep"],
      message: expect.stringMatching(/depth assumed at 18 in\.; no thickness stated/),
    }),
  ]);
  const deep = result.report?.find(r => r.label === "deep")?.value as ClashReport;
  expect(deep.total).toBe(0);
  expect(deep.not_checked).toEqual([
    expect.objectContaining({
      type: "hard",
      rule: "clash-hard",
      count: 1,
      elementIds: ["unstated-pad-deep"],
    }),
  ]);
  const stated = result.report?.find(r => r.label === "stated")?.value as ClashReport;
  expect(stated.total).toBe(0);
  expect(stated.not_checked).toBeUndefined();
});

it("reviews pad and floor overlap with linked slab bounds, excluding flush bearing and disabled links", async () => {
  installFirstPartyAddOns();
  const model: ModelState = {
    modelId: "deck-check", revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS,
    elements: { L1: { id: "L1", kind: "level", name: "Level 1", elevationMm: 0, authoredRev: {}, version: 1 } as unknown as BimElement },
  };
  const script = defineScript({
    kind: "layout", reads: { all: true, linked: true }, parameters: {},
    run(ctx) {
      const { mm } = units;
      const level = "L1";
      const xy = (x: number, y = 1500) => ({ x: mm(x), y: mm(y) });
      for (const [id, x, z] of [["overlap", 1500, -150], ["flush", 3500, -300], ["below", 5500, -600], ["small", 9500, -299]] as const) {
        building.footing(ctx, { id, level, at: xy(x), width: mm(1000), thickness: mm(400), baseOffset: mm(z) });
      }
      building.floor(ctx, { id: "floor", level, points: [xy(7000, 1000), xy(8000, 1000), xy(8000, 2000), xy(7000, 2000)], thickness: mm(150) });
      for (const includeLinked of [false, true]) {
        ctx.report(String(includeLinked), checks.clashReport(ctx, { types: ["hard"], detail: "compact", scope: "all", includeLinked }));
      }
    },
  });
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features, {}, {
    linkedSources: [{ modelId: "shell", label: "Shell", discipline: "architecture", elements: [
      { globalId: "deck", name: "Deck", ifcClass: "IfcSlab", kind: "slab", box: [0, 0, -300, 11000, 3000, 0] },
    ] }],
  });
  const result = await runScript(script, { slice, values: {}, scriptHash: "linked-slab-check" });
  expect(result.kind).toBe("edits");
  if (result.kind !== "edits") return;
  const report = (key: string) => result.report?.find(r => r.label === key)?.value as ClashReport;
  expect(report("false").total).toBe(0);
  const findings = report("true").findings ?? [];
  expect(findings.map(f => [f.elementIds[0], f.linked?.[0]?.globalId]).sort()).toEqual([["floor", "deck"], ["overlap", "deck"]]);
  for (const f of findings) expect(f.message).toMatch(/linked bounds/);
});

it("compares the merged target against the same linked deck without changing the working model", async () => {
  installFirstPartyAddOns();
  const model: ModelState = { modelId: "comparison", revision: asRevision(0), connections: [], settings: DEFAULT_SETTINGS, elements: {} };
  const script = defineScript({
    kind: "layout", reads: { all: true, linked: true }, parameters: {},
    run(ctx) {
      const { mm } = units;
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: mm(0) });
      for (const [id, x] of [["keep", 1500], ["remove", 3500]] as const) {
        building.footing(ctx, { id, level, at: { x: mm(x), y: mm(1500) }, width: mm(1000), thickness: mm(400), baseOffset: mm(-150) });
      }
      const remove = ctx.model.get("remove");
      const report = checks.mergeBranches(ctx, {
        base: { remove }, theirs: { incoming: { ...remove, id: asElementId("incoming") } },
        changedOnTheirs: ["remove", "incoming"], changedOnOurs: [], compareClashes: true,
      });
      const delta = report.clashComparison;
      expect(delta?.linkedModelIds).toEqual(["shell"]);
      expect(delta?.linked?.inherited.map(f => f.elementIds)).toEqual([["keep"]]);
      expect(delta?.linked?.introduced.map(f => f.elementIds)).toEqual([["incoming"]]);
      expect(delta?.linked?.resolved.map(f => f.elementIds)).toEqual([["remove"]]);
      expect(delta?.native.introduced).toEqual([]);
      const focused = checks.mergeBranches(ctx, {
        base: { remove }, theirs: { incoming: { ...remove, id: asElementId("incoming") } },
        changedOnTheirs: ["remove", "incoming"], changedOnOurs: [], compareClashes: "writes",
      }).clashComparison?.linked;
      expect(focused?.inherited).toEqual([]);
      expect(focused?.introduced).toEqual(delta?.linked?.introduced);
      expect(focused?.resolved).toEqual(delta?.linked?.resolved);
      expect(checks.clashes(ctx, { types: ["hard"], scope: "all" }).map(f => f.elementIds[0]).sort()).toEqual(["keep", "remove"]);
    },
  });
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features, {}, {
    linkedSources: [{ modelId: "shell", label: "Shell", discipline: "architecture", elements: [
      { globalId: "deck", name: "Deck", ifcClass: "IfcSlab", kind: "slab", box: [0, 0, -300, 11000, 3000, 0] },
    ] }],
  });
  const partial = defineScript({
    kind: "layout", reads: { all: true, linked: true }, parameters: {},
    run(ctx) {
      const report = checks.mergeBranches(ctx, { base: {}, theirs: {}, changedOnTheirs: [], changedOnOurs: [], compareClashes: true });
      expect(report.clashComparison?.native.introduced).toEqual([]);
      expect(report.clashComparison?.linked).toBeNull();
      ctx.report("Merge status", report.clean);
    },
  });
  await runScript(partial, { slice: { ...slice, linkedIncomplete: true, linkedUnread: ["Mechanical"] }, values: {}, scriptHash: "shell-unread" });
  await runScript(script, { slice, values: {}, scriptHash: "merge-deck-check" });
});
