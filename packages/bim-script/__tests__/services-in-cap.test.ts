// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, buildSheetSceneFor, DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, routes, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { OPEN_ENDS_CAPPED, OPEN_ENDS_LEFT, OPEN_ENDS_SHEET, showcaseDeleteOpenEnds, showcaseDeleteOpenEndsRuns, showcaseDeleteOpenEndsSheet } from "../../bim-first-party/src/seed/showcase-delete-open-ends";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { searchReference } from "../src/reference";

installFirstPartyAddOns();
const { ft, mm } = units;
const point = (x: number, y: number, z: number) => ({ x: mm(x), y: mm(y), z: mm(z) });

async function read(check: (ctx: ScriptContext) => void, elements: ModelState["elements"] = {}) {
  const model: ModelState = { modelId: "cap", revision: 0 as Revision, elements, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
    check(ctx);
    ctx.report("Checked the capped end", true);
  } });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "services-in-cap" });
}

it.each(["pipe cap clearance", "duct cap clearance", "holes for pipe caps"])("finds the service check for %s", query => {
  expect(searchReference(query, 3).map(hit => hit.name)).toContain("checks.servicesIn");
});

it("finds the tip of a pipe cap beyond its centerline end and leaves the space past it clear", async () => {
  await read(ctx => {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    routes.along(ctx, {
      level, domain: "pipe", system: { id: "water", kind: "domestic_cold_water" },
      size: routes.pipe(units.in(1.5), "copper"), height: ft(0), insulation: null,
      points: [{ x: ft(-2), y: ft(0) }, { x: ft(0), y: ft(0) }], capEnd: true,
    });
    const cap = ctx.model.ofKind("run_fitting").find(f => f.fittingType === "cap");
    if (!cap) throw new Error("Expected a cap on the pipe");
    // A 1.625 in OD tube has a cap projecting 0.15 OD, or 6.19 mm past x = 0.
    const testAt = (x: number) => checks.servicesIn(ctx, { box: { min: point(x, -2, -2), max: point(x + 2, 2, 2) }, margin: mm(0) });
    expect(testAt(2)).toMatchObject({ items: [{ id: cap.id }], notChecked: [] });
    expect(testAt(12)).toMatchObject({ items: [], notChecked: [] });
  });
});

it("finds the rim of a round duct cap outside the adjoining duct", async () => {
  await read(ctx => {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    routes.along(ctx, {
      level, domain: "duct", system: { id: "air", kind: "supply_air" },
      size: routes.round(units.in(8)), height: ft(0), insulation: null,
      points: [{ x: ft(-2), y: ft(0) }, { x: ft(0), y: ft(0) }], capEnd: true,
    });
    const cap = ctx.model.ofKind("run_fitting").find(f => f.fittingType === "cap");
    if (!cap) throw new Error("Expected a cap on the duct");
    // The duct stops at radius 101.6 mm. The cap rim reaches 103.632 mm.
    const zone = checks.servicesIn(ctx, { box: { min: point(-10, -1, 102), max: point(-5, 1, 103) }, margin: mm(0) });
    expect(zone).toMatchObject({ items: [{ id: cap.id }], notChecked: [] });
  });
});

it("flags a centered cap without a resolvable body as unchecked", async () => {
  const position = { x: 0, y: 0, z: 0 };
  const cap = {
    id: asElementId("cap"), kind: "run_fitting", version: 1, authoredRev: {}, domain: "pipe", levelId: asElementId("L1"),
    systemId: asElementId("absent"), fittingType: "cap", label: "End cap", position,
    ports: [{ id: "a", position, direction: { x: -1, y: 0, z: 0 }, size: { shape: "pipe", nominalMm: 38.1, material: "copper" } }],
  } as const;
  await read(ctx => {
    const zone = checks.servicesIn(ctx, { box: { min: point(-5, -5, -5), max: point(5, 5, 5) }, margin: mm(0) });
    expect(zone).toMatchObject({ items: [], notChecked: [{ id: cap.id }] });
  }, { cap });
});

it("matches the capped and open ends on Showcase P-116", async () => {
  const m = twoLevels("p116");
  for (const command of showcaseDeleteOpenEndsRuns()) m.ok({ ...command });
  for (const command of showcaseDeleteOpenEnds(m.head)) m.ok({ ...command });
  for (const command of showcaseDeleteOpenEndsSheet(m.head)) m.ok({ ...command });
  const scene = buildSheetSceneFor(m.head, OPEN_ENDS_SHEET, { projectName: "Showcase" });
  const note = scene.textBlocks?.find(block => block.itemId === "note-p116-open-ends");
  expect(note?.layout.lines.flatMap(line => line.pieces.map(piece => piece.text)).join("")).toContain("checks.servicesIn");
  await read(ctx => {
    for (const prefix of [OPEN_ENDS_CAPPED, OPEN_ENDS_LEFT]) {
      const run = ctx.model.get(`${prefix}-s1`);
      if (run.kind !== "run_segment") throw new Error("Expected a water main");
      const { x, y, z } = run.end;
      const zone = checks.servicesIn(ctx, { box: { min: point(x + 2, y - 2, z - 2), max: point(x + 4, y + 2, z + 2) }, margin: mm(0) });
      expect(zone.notChecked).toEqual([]);
      expect(zone.items.map(i => i.id)).toEqual(prefix === OPEN_ENDS_CAPPED ? [run.links.end?.elementId] : []);
    }
  }, m.head.elements);
});
