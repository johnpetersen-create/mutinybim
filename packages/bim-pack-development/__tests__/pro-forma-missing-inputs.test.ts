/**
 * @jest-environment node
 *
 * The pro forma names what it wasn't given. Before: one priced wall replaced
 * the whole building's cost per area ($2,500,000 read $3,000), and a missing
 * operating cost, vacancy or soft cost was worked as zero without a word.
 */
import { asElementId, COST_SOURCE_POINT, DEFAULT_SETTINGS, type BimElement, type CostRate, type CostSourceDef, type ModelState } from "@permitzip/bim-kernel";
import { bindModelPacks, contribute, definePack, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { DEAL_COST_SYSTEM, DEVELOPMENT_KIND, DEVELOPMENT_PACK, DEVELOPMENT_VALUE, PRO_FORMA_CALC, proForma, type HardCostFrom } from "../src";

const provenance = { ownedBy: { party: "o" }, source: "synthetic", date: "2026-10-01" };
const deal = (code: string, minor: number): CostRate => ({ classification: { system: DEAL_COST_SYSTEM, code }, unitRate: { minor, currency: "USD" }, measure: DEVELOPMENT_VALUE.area, per: "m2", provenance });
const CODES = "firm:cost_codes";
/** Per m² per year: rent $300, operating cost $80. Per m²: $2,500 to build. Walls coded W1: $300 per m. */
const BOOK: CostSourceDef = {
  id: "zo.book",
  party: { kind: "developer", id: "o", label: "Owner" },
  basis: "budget",
  currency: "USD",
  effectiveDate: "2026-10-01",
  visibility: { kind: "party_only" },
  rates: () => [deal("rent_per_area_year", 30_000), deal("operating_cost_per_area_year", 8_000), deal("cost_per_area", 250_000), { classification: { system: CODES, code: "W1" }, unitRate: { minor: 30_000, currency: "USD" }, measure: "qto.length", per: "m", provenance }],
};
const SET = PackSet.create([DEVELOPMENT_PACK, definePack({ id: "zo", name: "Owner test prices", version: "1.0.0", kernel: "^1.8.0" }, [contribute(COST_SOURCE_POINT, [BOOK])])]);
const ID = "pro-forma-missing";
beforeAll(() => bindModelPacks(ID, SET));

const record = (id: string, kind: string, values: object) => ({ id, kind, version: 1, authoredRev: {}, values }) as unknown as BimElement;
const AREA = record("PA", DEVELOPMENT_KIND.programArea, { [DEVELOPMENT_VALUE.area]: 1000 });
const assume = (which: string, fraction?: number) => record(`DA-${which}`, DEVELOPMENT_KIND.dealAssumption, { [DEVELOPMENT_VALUE.assumption]: which, ...(fraction !== undefined ? { [DEVELOPMENT_VALUE.fraction]: fraction } : {}) });
const wall = (id: string, y: number, code: string) => ({ id: asElementId(id), kind: "wall", version: 1, authoredRev: {}, partition: { level: "1", zone: "Z", discipline: "architecture" }, start: { x: 0, y }, end: { x: 10_000, y }, thickness: 150, height: 3000, wallType: "P", classification: [{ system: CODES, code }] }) as unknown as BimElement;
const modelOf = (els: readonly BimElement[]): ModelState => ({ modelId: ID, revision: 1 as ModelState["revision"], elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS });
const run = (els: readonly BimElement[], hardCostFrom?: HardCostFrom) => withPackSet(SET, () => proForma(modelOf(els), { costSourceId: "zo.book", reader: "o", ...(hardCostFrom ? { hardCostFrom } : {}) }));

const COMPLETE: Readonly<Record<string, BimElement>> = {
  rent: assume("rent_per_area_year"),
  opex: assume("operating_cost_per_area_year"),
  cost: assume("cost_per_area"),
  vacancy: assume("vacancy", 0.05),
  cap: assume("cap_rate", 0.06),
  soft: assume("soft_cost_fraction", 0.2),
};
const criteria = { id: "t", version: "1", title: "Test", electrical: { branchVoltageDropPct: 3, feederVoltageDropPct: 2, combinedVoltageDropPct: 5, powerFactor: 1, ambientC: 30 } };
const without = (...keys: readonly string[]) => run([AREA, ...Object.entries(COMPLETE).flatMap(([k, el]) => (keys.includes(k) ? [] : [el]))]);

describe("hard cost when some quantities are priced", () => {
  const drawn = [AREA, assume("cost_per_area"), wall("w1", 0, "W1"), wall("w2", 5000, "W2")];

  it("keeps the area estimate, and shows the priced amount beside it", () => {
    const r = run(drawn);
    expect([r.hardCostFrom, r.hardCost?.minor]).toEqual(["cost_per_area", 250_000_000]);
    expect(r.pricedQuantities).toEqual({ amount: { minor: 300_000, currency: "USD" }, coverage: { status: "partial", pricedCount: 1, unpricedCount: 1 } });
    expect(r.notes).toEqual(["Hard cost is the cost per area. Your price list makes the quantities drawn so far $3,000.00; 1 group has no price and is left out"]);
  });

  it("uses the priced quantities when asked, and says what they cover", () => {
    const r = run(drawn, "priced_quantities");
    expect([r.hardCostFrom, r.hardCost?.minor]).toEqual(["priced_quantities", 300_000]);
    expect(r.notes).toEqual(["Hard cost covers only what is drawn and priced; 1 group has no price and is left out"]);
  });

  it("uses them when there is no area estimate, with or without a program area", () => {
    expect(run([AREA, wall("w1", 0, "W1")]).hardCostFrom).toBe("priced_quantities");
    const noArea = run([assume("cost_per_area"), wall("w1", 0, "W1")]);
    expect([noArea.hardCostFrom, noArea.hardCost?.minor]).toEqual(["priced_quantities", 300_000]);
    expect(noArea.missing).toContain("No program area recorded, so nothing is worked out per m²");
  });

  it("falls back to the area estimate when asked for quantities and none are priced", () => {
    const r = run([AREA, assume("cost_per_area")], "priced_quantities");
    expect(r.hardCostFrom).toBe("cost_per_area");
    expect(r.notes).toEqual(["Your price list prices nothing drawn yet, so hard cost is the cost per area"]);
  });
});

describe("an input nobody recorded", () => {
  it("is not mentioned when nothing is missing", () => {
    const r = without();
    expect([r.noi?.minor, r.totalCost?.minor]).toEqual([20_500_000, 300_000_000]);
    expect([r.missing, r.notes]).toEqual([[], []]);
  });

  it.each([
    ["opex", "No operating cost recorded, so no net operating income, value, margin or yield"],
    ["rent", "No rent recorded, so no net operating income, value, margin or yield"],
  ])("leaves income, value, margin and yield blank with no %s", (key, message) => {
    const r = without(key);
    expect([r.noi, r.value, r.margin, r.yieldOnCost]).toEqual([null, null, null, null]);
    expect(r.totalCost?.minor).toBe(300_000_000);
    expect(r.missing).toEqual([message]);
  });

  it("keeps the figures with no vacancy or soft cost, and says none is included", () => {
    const r = without("vacancy", "soft");
    expect([r.rentCollected?.minor, r.totalCost?.minor]).toEqual([30_000_000, 250_000_000]);
    expect(r.missing).toEqual(["No vacancy recorded, so none is taken off the rent", "No soft cost recorded, so none is in the total cost"]);
  });

  it("counts zero rent and full operating cost when none of the floor area is rentable", () => {
    const area = record("PA", DEVELOPMENT_KIND.programArea, { [DEVELOPMENT_VALUE.area]: 1000, [DEVELOPMENT_VALUE.rentableFraction]: 0 });
    const inputs = [area, ...Object.values(COMPLETE)];
    const r = run(inputs);
    expect([r.grossArea, r.rentableArea]).toEqual([1000, 0]);
    expect([r.rentCollected?.minor, r.operatingCost?.minor, r.noi?.minor]).toEqual([0, 8_000_000, -8_000_000]);
    expect(r.missing).toEqual([]);
    const out = withPackSet(SET, () => PRO_FORMA_CALC.execute({ costSourceId: "zo.book", reader: "o" }, { code: null, criteria, model: modelOf(inputs) }));
    expect(out.ok && out.output.detail).toMatchObject({ rentCollected: { minor: 0 }, noi: { minor: -8_000_000 } });
  });

  it("takes a recorded 0 as an answer, and names a blank record once", () => {
    const rest = [COMPLETE.rent!, COMPLETE.opex!, COMPLETE.cost!, COMPLETE.cap!, COMPLETE.soft!];
    expect(run([AREA, ...rest, assume("vacancy", 0)]).missing).toEqual([]);
    expect(run([AREA, ...rest, assume("vacancy")]).missing).toEqual(["The vacancy assumption has no amount"]);
  });

  it("reaches the calc's reader: gaps as warnings, the choice of hard cost as information", () => {
    const out = withPackSet(SET, () => PRO_FORMA_CALC.execute({ costSourceId: "zo.book", reader: "o", hardCostFrom: "priced_quantities" }, { code: null, criteria, model: modelOf([AREA, COMPLETE.rent!, COMPLETE.cost!, COMPLETE.vacancy!, COMPLETE.soft!, wall("w1", 0, "W1")]) }));
    expect(out.ok && out.output.issues.map((i) => i.severity)).toEqual(["warning", "info"]);
    expect(out.ok && out.output.values.find((v) => v.key === "hard_cost")?.value).toBe("$3,000.00");
    expect(out.ok && out.output.values.find((v) => v.key === "noi")?.value).toBeNull();
  });
});
