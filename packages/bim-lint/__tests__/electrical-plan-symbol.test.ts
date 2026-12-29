/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { buildSheetSceneFor, buildViewScene, placedSymbol, builtinPartType, refreshBuiltinPartTypes, withUpgradePolicy, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { mergeProposalChecks } from "../src";
import { config, engineFor, Model } from "./fixtures";

const rule = "electrical-plan-symbol-review";
const stock = builtinPartType("builtin:disconnect-nf-60-480@1")!.definition;
function place(partType: PartTypeDefinition) {
  const model = new Model();
  withUpgradePolicy(() => true, () => model.ok({
    type: "place_part", partId: "device", typeId: "custom", partType, mark: "P-1",
    levelId: "lvl-1", position: { x: 1000, y: 1000 }, offsetMm: 1500,
  }));
  return model;
}
const hits = (m: Model) => engineFor(m.head).check({ config: config() }).filter(f => f.rule === rule);

it.each(["DS", "DF"])("flags the old boxed %s on a disconnect and clears after a type edit", text => {
  const m = place({ ...stock, symbol: [
    { kind: "rect", center: [0, 2], size: [5.4, 4], fill: "mask", units: "paper" },
    { kind: "rect", center: [0, 0.35], size: [5.4, 0.7], fill: "solid", units: "paper" },
    { kind: "text", at: [0, 2], text, heightMm: 1.75, units: "paper" },
  ] });
  expect(hits(m)).toMatchObject([{ severity: "warning", elementIds: ["device"], message: expect.stringContaining("P-1") }]);
  expect(mergeProposalChecks(m.head, ["custom"]).top.some(f => f.rule === rule)).toBe(true);
  m.ok({ type: "save_part_types", types: [{ typeId: "custom", definition: stock }] });
  expect(hits(m)).toEqual([]);
});

it("keeps daylight sensors and custom disconnect symbols with a handle", () => {
  expect(hits(place(builtinPartType("builtin:daylight-sensor@1")!.definition))).toEqual([]);
  expect(hits(place({ ...stock, symbol: [...stock.symbol, { kind: "text", at: [3, 0], text: "DS", heightMm: 1.5 }] }))).toEqual([]);
});

function fixture(symbol: PartTypeDefinition["symbol"], view: "plan" | "below" = "plan") {
  return place({ ...stock, category: "lighting_fixture", familyName: "Sample fixture", symbol, geometry: [],
    model: {
      schema: 2, id: "light", referencePlanes: [], types: [],
      sketches: [{ id: "base_ring", name: "Footprint", plane: "base", points: [{ id: "p", u: 0, v: 0 }],
        entities: [{ kind: "circle", id: "ring", center: "p", radius: 25 }], constraints: [] }],
      profiles: [{ id: "outline", name: "Outline", sketch: "base_ring", outer: { edges: ["ring"] } }],
      features: [{ kind: "extrude", id: "solid", name: "Body", operation: "join", profile: "outline", start: 0, end: 60 }],
      symbols: [{ id: "ref", name: "Lamp", view, detailLevels: ["medium"], symbolId: "electrical.plan_downlight_em" }], planDisplay: "symbol",
    } });
}

it("warns when a second body covers a downlight, allowing labels and separate views or detail levels", () => {
  const body = { kind: "rect", center: [0, 0], size: [4, 2], fill: "mask", units: "paper" } satisfies PartTypeDefinition["symbol"][number];
  expect(hits(fixture([body]))).toHaveLength(1);
  expect(hits(fixture([body], "below"))).toEqual([]);
  expect(hits(fixture([{ ...body, detailLevels: ["fine"] }]))).toEqual([]);
  expect(hits(fixture([{ kind: "text", at: [2, 2], text: "X", heightMm: 1.5 }]))).toEqual([]);
});

it.each(["mask", "solid"] as const)("checks offset %s bodies over the lamp at the same detail level", fill => {
  const rect = { kind: "rect", center: [0.5, 0], size: [6, 6], fill, units: "paper" } satisfies PartTypeDefinition["symbol"][number];
  const circle = { kind: "circle", center: [-0.5, 0.5], radius: 3, fill, units: "paper" } satisfies PartTypeDefinition["symbol"][number];
  for (const mark of [rect, circle]) {
    const m = fixture([mark]);
    expect(hits(m)).toMatchObject([{ elementIds: ["device"], message: expect.stringContaining("medium detail") }]);
    expect(mergeProposalChecks(m.head, ["custom"]).top.some(f => f.rule === rule)).toBe(true);
    expect(hits(fixture([{ ...mark, detailLevels: ["coarse", "fine"] }]))).toEqual([]);
  }
  expect(hits(fixture([{ ...rect, center: [6, 0] }]))).toEqual([]);
  // Its bounding square includes the origin, but the disk misses the lamp entirely.
  expect(hits(fixture([{ ...circle, center: [6, 6], radius: 6.1 }]))).toEqual([]);
});

it("refreshes an old pinned symbol on the rotated plan and live legend without changing equipment", () => {
  const m = new Model();
  const typeId = "builtin:disconnect-nf-60-480@1";
  m.ok({ type: "place_part", partId: "switch", typeId, partType: { ...stock, symbol: [
    { kind: "rect", center: [0, 2], size: [5.4, 4], fill: "mask", units: "paper" },
    { kind: "text", at: [0, 2], text: "DS", heightMm: 1.75, units: "paper" },
  ] }, mark: "SW-1", rotationDeg: 90, levelId: "lvl-1", position: { x: 1500, y: 1200 }, offsetMm: 1200 });
  m.ok({ type: "create_view", viewId: "power", name: "Power", viewType: "floor_plan",
    crop: { min: { x: 0, y: 0 }, max: { x: 4000, y: 3000 } }, props: { level: "Level 1", scale: 48, discipline: "electrical" } });
  m.ok({ type: "create_sheet", sheetId: "sheet", number: "E-1", name: "Legend" });
  m.ok({ type: "add_field_block", itemId: "legend", sheetId: "sheet", at: { x: 40, y: 40 },
    block: { template: "Symbols", table: { kind: "legend", includeSystems: false } } });
  const plan = () => buildViewScene(m.head, "power").scene.primitives;
  const legend = () => buildSheetSceneFor(m.head, "sheet", { projectName: "Sample" }).primitives.filter(p => p.noteId === "legend");
  const label = expect.objectContaining({ kind: "text", text: "DS" });
  expect(plan()).toContainEqual(label);
  expect(legend()).toContainEqual(label);
  const placed = m.head.elements.switch;
  const refresh = refreshBuiltinPartTypes(m.head, { typeIds: [typeId] });
  if (!refresh.command) throw new Error("Expected a symbol refresh");
  m.ok(refresh.command);
  expect(m.head.elements.switch).toEqual(placed);
  expect(m.head.elements[typeId]).toMatchObject({ definition: { connectors: stock.connectors, geometry: stock.geometry } });
  expect(plan()).not.toContainEqual(label);
  expect(legend()).not.toContainEqual(label);
  expect(legend().some(p => p.kind === "text" && p.text.includes("Disconnect switch"))).toBe(true);
  expect(refreshBuiltinPartTypes(m.head, { typeIds: [typeId] }).command).toBeNull();
});

const wallOutlet = builtinPartType("builtin:gfci-receptacle@1")!.definition;
const ring = { kind: "circle", center: [0, 2], radius: 1.5, fill: "mask", units: "paper" } satisfies PartTypeDefinition["symbol"][number];
const frame = { kind: "rect", center: [0, 2], size: [4, 4], fill: "mask", units: "paper" } satisfies PartTypeDefinition["symbol"][number];
const blades = wallOutlet.symbol.filter(mark => mark.kind === "line");

it("checks the wall mount against a boxed duplex and clears when the shared symbol uses a GFI dot", () => {
  const m = place({ ...wallOutlet, symbol: [frame, ring, ...blades] });
  expect(hits(m)).toMatchObject([{ severity: "warning", elementIds: ["device"], message: expect.stringContaining("floor box") }]);
  expect(mergeProposalChecks(m.head, ["custom"]).top.some(f => f.rule === rule)).toBe(true);
  const before = m.head.elements.device;
  m.ok({ type: "save_part_types", types: [{ typeId: "custom", definition: { ...wallOutlet, symbol: [
    ring, ...blades, { kind: "circle", center: [1.6, 3.5], radius: 0.35, fill: "solid", units: "paper" },
  ] } }] });
  expect(hits(m)).toEqual([]);
  expect(m.head.elements.device).toEqual(before);
  expect(m.head.elements.custom).toMatchObject({ definition: { connectors: wallOutlet.connectors, geometry: wallOutlet.geometry } });
});

it("keeps real floor boxes, GFI labels and unrelated geometry out of wall symbol warnings", () => {
  for (const type of ["floor-receptacle", "floor-receptacle-quad", "gfci-receptacle", "countertop-receptacle"]) {
    expect(hits(place(builtinPartType("builtin:" + type + "@1")!.definition))).toEqual([]);
  }
  expect(hits(place({ ...wallOutlet, symbol: [ring, frame] }))).toEqual([]);
  expect(hits(place({ ...wallOutlet, symbol: [ring, ...blades, { ...frame, units: "model" }] }))).toEqual([]);
  expect(hits(place({ ...wallOutlet, symbol: [ring, ...blades, { ...frame, center: [4, 2] }] }))).toEqual([]);
  expect(hits(place({ ...wallOutlet, symbol: [{ ...ring, detailLevels: ["fine"] }, ...blades, { ...frame, detailLevels: ["coarse"] }] }))).toEqual([]);
});

it("checks the actual mounted plan marks, including rotated side-on placements", () => {
  const partType = { ...wallOutlet, symbol: [frame, ring, ...blades] };
  for (const mount of ["on_side", "turned_over"] as const) {
    const m = new Model();
    withUpgradePolicy(() => true, () => m.ok({
      type: "place_part", partId: "device", typeId: "custom", partType,
      levelId: "lvl-1", position: { x: 1000, y: 1000 }, offsetMm: 1500, mount, rotationDeg: 45,
    }));
    const type = m.head.elements.custom, device = m.head.elements.device;
    if (type?.kind !== "part_type" || device?.kind !== "part") throw new Error("Expected a placed device");
    const marks = placedSymbol(type, device);
    expect(marks.some(s => s.kind === "circle")).toBe(mount !== "on_side");
    expect(hits(m)).toHaveLength(mount === "on_side" ? 0 : 1);
  }
});
