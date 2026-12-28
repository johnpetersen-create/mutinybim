/**
 * @jest-environment node
 *
 * The `quantity_delta` read measures with the add-ons the session's model
 * uses, as the saved-versions read (`readSavedVersionDelta`) and a script's
 * model slice already do. Before the fix it measured with the built-in rules
 * only: an add-on class's measure was missing (its area row) and its rows
 * were grouped as a generic component instead of under the add-on's class.
 */
import { DEFAULT_SETTINGS, MEASURE_RULE_POINT, asRevision, changedBetween, quantityDeltasBetween, type BimElement, type MeasureRuleDef, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks, contribute, definePack, unbindModelPacks, withModelPacks } from "@permitzip/bim-kernel/packs";
import { CLASS_POINT } from "@permitzip/bim-kernel/registry";
import { answerQuantityDelta, branchHistory, storeHistory, type HistorySource } from "../src";
import { historyOf, type History } from "../../bim-kernel/__tests__/o8-fixtures";

const widget = (id: string): BimElement => ({
  id, kind: "component", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "architecture" },
  category: "zz_widget", typeName: "Widget", position: { x: 0, y: 0 }, size: { x: 1000, y: 500 }, rotationDeg: 0,
} as unknown as BimElement);

const WIDGET_RULE: MeasureRuleDef = {
  id: "zz.widget", label: "Widgets", classes: ["zz.widget"],
  measures: [
    { key: "qto.count", kind: "count", unit: "ea", from: "one per widget", primary: true },
    { key: "qto.area", kind: "area", unit: "m2", from: "its footprint × 2 sides", label: "Panel area" },
  ],
  measure: (el): Readonly<Record<string, number>> => (el.kind === "component" ? { "qto.count": 1, "qto.area": (2 * el.size.x * el.size.y) / 1e6 } : {}),
};
const ADDON = definePack({ id: "zz", name: "Test widgets", version: "1.0.0", kernel: "^1.0.0" }, [
  contribute(CLASS_POINT, [{ id: "zz.widget", label: "Widgets", discipline: "general", parent: "arch.component", recognize: { elementKinds: ["component"], where: [{ path: "category", op: "equals", value: "zz_widget" }] } }]),
  contribute(MEASURE_RULE_POINT, [WIDGET_RULE]),
]);

function source(h: History, fromRevision = 0): HistorySource {
  return { head: async () => h.head, changesSince: async (revision: number) => h.changesets.filter((cs) => cs.revision > Math.max(revision, fromRevision)) };
}

const labels = (ds: readonly { readonly label: string }[]) => ds.map((d) => d.label).sort();

const MODEL = "quantity-delta-addon";
const base: ModelState = { modelId: MODEL, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const history = historyOf(base, [{ written: [widget("g1")] }], "qdelta-addon");

afterEach(() => unbindModelPacks(MODEL));

describe("quantity_delta measures with the model's add-ons", () => {
  it("measures an add-on class with its own rule and groups it under its class", async () => {
    bindModelPacks(MODEL, PackSet.create([ADDON]));
    const out = await answerQuantityDelta(
      { type: "quantity_delta", requestId: "a1", from: 0, to: "head", all: true },
      { history: storeHistory(source(history)), headNow: history.head.elements, model: history.head },
    );
    if (out?.type !== "quantity_delta_result") throw new Error(JSON.stringify(out));
    // The add-on's rule: footprint × 2 sides = 1 m². The built-in component rule reads 0.5 m².
    const area = out.deltas.find((d) => d.measure === "qto.area");
    expect(area).toMatchObject({ delta: 1 });
    expect(area?.label).toContain("widgets");
    // Like with like: the same as the kernel's delta over the two full models with the add-on in force.
    const full = withModelPacks(MODEL, () => quantityDeltasBetween(base.elements, history.head.elements, changedBetween(history.changesets, 0, 1), { all: true }));
    expect(labels(out.deltas)).toEqual(labels(full));
  });

  it("measures a branch against Main with the branch model's add-ons", async () => {
    const branchModel = "quantity-delta-addon-branch";
    bindModelPacks(branchModel, PackSet.create([ADDON]));
    try {
      const mainHistory = historyOf(base, [{ written: [] }], "qdelta-main");
      const atBase: ModelState = { ...base, modelId: branchModel, revision: asRevision(1) };
      const onBranch = historyOf(atBase, [{ written: [widget("g2")] }], "qdelta-branch");
      const mainReader = storeHistory(source(mainHistory));
      const out = await answerQuantityDelta(
        { type: "quantity_delta", requestId: "a3", from: { model: "main", revision: "head" }, to: "head", all: true },
        { history: branchHistory({ baseRevision: 1 }, source(onBranch, 1), mainReader), main: mainReader, branch: { baseRevision: 1 }, headNow: onBranch.head.elements, model: onBranch.head },
      );
      if (out?.type !== "quantity_delta_result") throw new Error(JSON.stringify(out));
      expect(out.deltas.find((d) => d.measure === "qto.area")).toMatchObject({ delta: 1 });
    } finally { unbindModelPacks(branchModel); }
  });

  it("a model without the add-on is measured with the built-in rules", async () => {
    const out = await answerQuantityDelta(
      { type: "quantity_delta", requestId: "a2", from: 0, to: "head", all: true },
      { history: storeHistory(source(history)), headNow: history.head.elements, model: history.head },
    );
    if (out?.type !== "quantity_delta_result") throw new Error(JSON.stringify(out));
    expect(out.deltas.some((d) => d.label.includes("widget"))).toBe(false);
    expect(out.deltas.find((d) => d.measure === "qto.area")).toMatchObject({ delta: 0.5 });
  });
});
