/**
 * @jest-environment node
 *
 * Showcase S-626: a wood product catalog with a joist designed on it, and S-613's hold-downs checked as product, post and anchor.
 */
import { commandSchema, executeCommand, playCopy, sheetProof, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { connectorSetOf, connectorSettingValues, lateralSystemOf, readConnectorSettings, woodDesignRecords, woodDesignState } from "@permitzip/bim-pack-structural";
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { RESIDENTIAL_DESIGN_IDS } from "../src/seed/showcase-residential-design";
import { WOOD_PRODUCTS_GROUP, WOOD_PRODUCTS_IDS as ids, WOOD_PRODUCTS_SHEET, woodProductsCatalogValues, woodProductsJoist } from "../src/seed/showcase-wood-products";

const model = guestStudy("showcase-s626", WOOD_PRODUCTS_GROUP);
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const set = (m: ModelState) => withModelStatePacks(m, () => connectorSetOf(m.elements, m.elements[ids.connectors]!)!);
const joist = (m: ModelState) => withModelStatePacks(m, () => woodDesignRecords(m.elements, RESIDENTIAL_DESIGN_IDS.transfer).filter((r) => r.memberKey === woodProductsJoist(m)).map((r) => ({ status: r.status, stale: woodDesignState(m.elements, r).stale })));

describe("Showcase S-626: wood products and connections", () => {
  it("checks every hold-down as product, post and anchor, with nothing left open", () => {
    const r = set(model);
    expect(r.findings.map((f) => `${f.severity} ${f.message}`)).toEqual([]);
    expect(r.complete).toBe(true);
    expect(r.connections).toEqual([expect.objectContaining({ id: "HD1", choice: "current", status: "ok", overall: "ok" })]);
    expect(r.connections[0]!.memberSides).toEqual([expect.objectContaining({ state: "current" })]);
    // 4,000 lb on 0.75 x 0.226 x 58,000 lb of steel; three bolts share the sill's 4,400 lb, each 12 in. from the wall's end.
    expect(r.anchorages.map((a) => [a.id, a.status, a.state])).toEqual([["AB1", "passes", "current"], ["AB2", "passes", "current"]]);
    expect(r.anchorages[0]!.result!.checks.find((c) => c.key === "steel_tension")!.utilisation).toBeCloseTo(4000 / 9831, 4);
    expect(r.anchorages[1]!.result!.checks.find((c) => c.key === "steel_shear")!.utilisation).toBeCloseTo(4400 / 3 / 5112.12, 4);
  });
  it("goes stale where the wall forces or the catalog change, and nowhere else", () => {
    expect(joist(model)).toEqual([{ status: "passes", stale: false }]);
    const revised = run(model, { type: "set_element_values", elementIds: [ids.catalog], values: woodProductsCatalogValues("B") } as Command);
    expect(joist(revised)).toEqual([{ status: "passes", stale: true }]);
    expect(set(revised).anchorages.map((a) => a.state)).toEqual(["current", "current"]);
    const footing = run(model, { type: "delete_elements", ids: [RESIDENTIAL_DESIGN_IDS.footings[0]], policy: "disconnect" } as Command);
    expect(withModelStatePacks(footing, () => lateralSystemOf(footing.elements, footing.elements[RESIDENTIAL_DESIGN_IDS.lateral]!)!.complete)).toBe(false);
    expect(set(footing).complete).toBe(false);
  });
  it("is reported by the model check when an anchor is too shallow or in Seismic Design Category D", () => {
    const { settings } = readConnectorSettings(model.elements[ids.connectors] as never);
    const [ab1, ab2] = settings.anchorages!;
    const spec = (a: typeof ab1, o: object) => ({ ...a!, anchorage: { ...a!.anchorage, ...o } });
    const encoded = connectorSettingValues({ ...settings, anchorages: [
      spec(ab1, { anchors: { ...(ab1!.anchorage.anchors as object), embedment_in: 2.5 } }),
      // Keep the independent wind and seismic envelopes. Changing both to seismic
      // drops the wind case before the category check can run.
      spec(ab2, { seismic: { sdc: "D", source: "test" } }),
    ] });
    if ("refused" in encoded) throw new Error(encoded.refused);
    const anchorages = Object.fromEntries(Object.entries(encoded.values).filter(([k]) => k.startsWith("struct.connector_anchorages")));
    const found = (m: ModelState) => withModelStatePacks(m, () => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule.startsWith("struct.wood_connector_") && f.elementIds.includes(ids.connectors)).map((f) => f.message); });
    expect(found(model)).toEqual([]);
    const said = found(run(model, { type: "set_element_values", elementIds: [ids.connectors], values: anchorages } as Command)).join("\n");
    expect(said).toMatch(/Anchors AB1: Concrete breakout in tension is over/);
    expect(said).toMatch(/Anchors AB2: not fully checked. Seismic design of the anchors in Seismic Design Category D/);
    expect(said).toMatch(/Anchors AB1: they were checked for other loads, anchors or concrete/);
  }, 120_000);
  it("prints clean on its sheet, and a guest's copy holds no value, load or anchor", () => {
    expect(sheetProof(model, WOOD_PRODUCTS_SHEET, { projectName: "Showcase" }).findings.map((f) => f.message)).toEqual([]);
    const guest = playCopy(model, GUEST_STUDY).model;
    expect(guest.elements[ids.catalog]).toBeDefined();
    expect(guest.elements[ids.connectors]).toBeDefined();
    expect(JSON.stringify([guest.elements[ids.catalog] ?? {}, guest.elements[ids.connectors] ?? {}])).not.toMatch(/Synthetic|psi|_lb|anchorages|member_sides/i);
  });
});
