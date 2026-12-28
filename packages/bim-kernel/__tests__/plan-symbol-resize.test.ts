/** @jest-environment node */
import { partTypeDefinitionSchema, planSymbolResize, resolveGeometry, resolveSymbol } from "../src";
import { activeSymbolRegistry, withSymbolRegistry, withSymbolRows } from "../src/categories";
import { resolvePartPlan } from "../src/drawing/part-outline";
import { twoLevels } from "./a13a-fixtures";

function fixture(fixed: boolean) {
  const log = twoLevels("plan-symbol");
  log.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "L1", scale: 50 } });
  log.ok({
    type: "place_part", partId: "stop", typeId: "type", levelId: "L1", position: { x: 0, y: 0 }, mark: "A",
    partType: {
      familyName: "Stop", typeName: "600", category: "generic", typeParams: [], typeValues: {}, connectors: [],
      instanceParams: [
        { name: "w", label: "Width", kind: "length", min: fixed ? 600 : 100, max: 600, default: 600 },
        { name: "d", label: "Depth", kind: "length", default: 300 },
      ],
      symbol: [{ kind: "rect", center: [0, 0], size: [{ param: "w" }, { param: "d" }] }],
      geometry: [{ kind: "box", center: [0, 0, 600], size: [600, 300, 1200] }],
      tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    },
  });
  const { plan, stop, type } = log.head.elements;
  if (plan?.kind !== "view" || stop?.kind !== "part" || type?.kind !== "part_type") throw Error("Missing symbol");
  return { log, plan, stop, def: type.definition };
}

it("requires two independently writable lengths even when the width is an instance parameter", () => {
  const { log, plan, stop } = fixture(true);
  expect(planSymbolResize(log.head, plan, stop, 50)).toBeNull();
});

it("replays and undoes just the plan dimensions without altering the body", () => {
  const { log, plan, stop, def } = fixture(false);
  expect(planSymbolResize(log.head, { ...plan, viewType: "section" }, stop, 50)).toBeNull();
  expect(planSymbolResize(log.head, { ...plan, deleted: true }, stop, 50)).toBeNull();
  expect(planSymbolResize(log.head, plan, stop, 0)).toBeNull();
  const axes = planSymbolResize(log.head, plan, stop, 50);
  if (!axes) throw Error("Expected resize grips");
  const change = log.ok({ type: "set_parameters", id: stop.id, scope: "instance", values: { [axes.width.name]: 450, [axes.depth.name]: 200 } });
  const edited = log.head.elements[stop.id];
  if (edited?.kind !== "part") throw Error("Missing part");
  expect(resolveSymbol(def, edited.values)[0]).toMatchObject({ size: { x: 450, y: 200 } });
  expect(resolveGeometry(def, edited.values)).toEqual(resolveGeometry(def, stop.values));
  log.ok({ type: "undo", revision: change.revision });
  const restored = log.head.elements[stop.id];
  if (restored?.kind !== "part") throw Error("Missing restored part");
  expect(resolveSymbol(def, restored.values)).toEqual(resolveSymbol(def, stop.values));
});

it("ignores a fixed registry rectangle while the editable rectangle is hidden at medium detail", () => {
  const { log, plan, stop, def } = fixture(false);
  const symbols = withSymbolRows(activeSymbolRegistry(), [{
    id: "firm:stop", label: "Stop", connectionPoint: [0, 0],
    primitives: [{ kind: "rect", center: [0, 0], size: [600, 300] }],
  }]);
  const type = log.head.elements[stop.typeId];
  if (type?.kind !== "part_type") throw Error("Missing type");
  const definition = partTypeDefinitionSchema.parse({
    ...def,
    symbol: def.symbol.map(s => ({ ...s, detailLevels: ["fine"] })),
    geometry: [],
    model: {
      schema: 2, id: "stop", referencePlanes: [], sketches: [], profiles: [], features: [], types: [], planDisplay: "symbol",
      symbols: [{ id: "fixed", name: "Fixed", view: "plan", detailLevels: ["medium"], symbolId: "firm:stop" }],
    },
  });
  const model = { ...log.head, elements: { ...log.head.elements, [type.id]: { ...type, definition } } };
  withSymbolRegistry(symbols, () => {
    const drawn = resolvePartPlan(model, stop, null, "medium", 50);
    expect(drawn?.symbols).toMatchObject([{ kind: "rect", size: { x: 600, y: 300 } }]);
    expect(planSymbolResize(model, { ...plan, props: { ...plan.props, detailLevel: "medium" } }, stop, 50)).toBeNull();
    expect(planSymbolResize(model, { ...plan, props: { ...plan.props, detailLevel: "fine" } }, stop, 50)).toMatchObject({ width: { name: "w" }, depth: { name: "d" } });
  });
});
