/**
 * @jest-environment node
 *
 * Showcase S-654: a made-up maker's catalog, its hangers compared on S-613's
 * floor, and the two copied and chosen. The sheet prints clean.
 */
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { RESIDENTIAL_DESIGN_GROUP } from "../src/seed/showcase-residential-design";
import { CONNECTOR_CATALOG_GROUP, CONNECTOR_CATALOG_IDS as IDS, CONNECTOR_CATALOG_SHOWCASE_SHEET } from "../src/seed/showcase-connector-catalog";
import { playCopy, sheetProof, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { compareConnectors, connectorCatalogValues, connectorSetOf, readConnectorCatalog } from "@permitzip/bim-pack-structural";

const model = guestStudy("showcase-s654", RESIDENTIAL_DESIGN_GROUP, CONNECTOR_CATALOG_GROUP);
const inPack = <T>(f: () => T): T => withModelStatePacks(model, f);
const set = (m: ModelState) => inPack(() => connectorSetOf(m.elements, m.elements[IDS.set]!)!);
const withCatalog = (patch: (c: NonNullable<ReturnType<typeof readConnectorCatalog>["catalog"]>) => Parameters<typeof connectorCatalogValues>[0]): ModelState => {
  const el = model.elements[IDS.catalog]!;
  const r = connectorCatalogValues(patch(readConnectorCatalog(el).catalog!));
  if ("refused" in r) throw new Error(r.refused);
  return { ...model, elements: { ...model.elements, [IDS.catalog]: { ...el, values: Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null)) } as BimElement } };
};
const lint = (m: ModelState) => inPack(() => {
  const alone: ModelState = { ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id, e]) => id.startsWith("s613-") || id.startsWith("s654-") || e.kind === "level" || e.kind === "determination")) };
  const e = new LintEngine(); e.build(alone, []);
  return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.some((id) => id.startsWith("s654-")));
});

describe("Showcase S-654", () => {
  it("prints clean", () => {
    expect(inPack(() => sheetProof(model, CONNECTOR_CATALOG_SHOWCASE_SHEET).findings)).toEqual([]);
  });
  it("has every connection chosen from the catalog and checked", () => {
    const r = set(model);
    expect(r.connections.map((c) => [c.id, c.status, c.choice, c.product?.from?.catalog])).toEqual([["H1", "ok", "current", IDS.catalog], ["H2a", "ok", "current", IDS.catalog], ["H2b", "ok", "current", IDS.catalog]]);
    // The products' own ratings pass. That the wood under the hanger isn't checked here is said beside them.
    expect(r.findings.map((f) => [f.code, f.severity])).toEqual([["member-side-unchecked", "info"]]);
    expect(r.complete).toBe(true);
  });
  it("says why each other record doesn't pass", () => {
    const rows = inPack(() => compareConnectors(model.elements, model.elements[IDS.set]!, "H2a")!);
    const why = Object.fromEntries(rows.map((x) => [x.model, x.fits ? "passes" : x.why.join(" ")]));
    expect(why["SYN-D45"]).toBe("passes");
    expect(why["SYN-A210H"]).toContain("the least it covers is 0.5");
    expect(why["SYN-E50"]).toContain("over its 50 lb down");
    expect(why["SYN-C210-2"]).toContain("takes a carried member width of 3 to 3.1 in");
  });
  it("has no check against it, until the maker revises the document", () => {
    expect(lint(model).map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
    const revised = withCatalog((c) => ({ ...c, source: { ...c.source, revision: "Rev B" } }));
    expect(set(revised).findings.map((f) => f.code)).toEqual(["catalog-revised", "catalog-revised", "member-side-unchecked"]);
    expect(lint(revised).map((f) => f.rule)).toEqual(["struct.wood_connector_review", "struct.wood_connector_review"]);
    // Nothing was swapped or recalculated.
    expect(set(revised).connections.map((c) => c.signature)).toEqual(set(model).connections.map((c) => c.signature));
  });
  it("reports a catalog that can't be read", () => {
    const el = model.elements[IDS.catalog]!;
    const broken: ModelState = { ...model, elements: { ...model.elements, [IDS.catalog]: { ...el, values: { "struct.catalog_source": "{" } } as BimElement } };
    expect(lint(broken).map((f) => f.rule).sort()).toEqual(["struct.wood_connector_check", "struct.wood_connector_review", "struct.wood_connector_review"]);
  });
  it("gives a guest none of the maker's values", () => {
    const guest = inPack(() => playCopy(model, GUEST_STUDY)).model.elements;
    expect(JSON.stringify([guest[IDS.catalog] ?? null, guest[IDS.set] ?? null])).not.toMatch(/SYN-|Synthetic|capacit|catalog_records/);
  });
});
