/**
 * #1098 review: the legacy electrical tools print a panel's demand the way
 * its schedule does. A panel that names its own demand profile (with a
 * reason) is reported under that profile, and a refused calculation says
 * why, instead of the tool's own rules silently giving another number.
 * Figures are made up for the test; none is a code value.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinFormTemplate, evaluateFormSchedule, withUpgradePolicy } from "@permitzip/bim-kernel";
import { connectedLoadsOnly, necElectricalRules } from "@permitzip/bim-pack-electrical";
import { referenceBuilding, type Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { describeElectrical } from "../src/trades/electrical";
import { formScheduleReport } from "../src/library/schedules";

const SAVED = {
  type: "demand_profile",
  name: "project.h1",
  description: "",
  edition: "2023",
  profile: { id: "project.h1", label: "H1 lab demand", version: "1", base: "nec-2023", overrides: [{ line: "lighting", rule: { kind: "factor", factor: 0.5 }, reason: "Made-up test decision" }] },
};

const set = (b: Building, values: Record<string, string | null>) => withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["h1"], values } as never));
type Node = { name: string; demand_va: number; rules?: string; demand_profile?: { profile: string; used: boolean }; demand_refused?: string };
const h1 = (b: Building) => (describeElectrical(b.head, necElectricalRules("2023"), "NEC 2023", "H1", false) as { nodes: Node[] }).nodes[0]!;
const form = () => ({ kind: "panel" as const, elementId: "h1", template: builtinFormTemplate("panel"), rules: "nec-2023" });
const printedDemand = (b: Building) => evaluateFormSchedule(b.head, form()).totals.find((t) => t.label === "TOTAL DEMAND LOAD")?.value ?? null;

describe("legacy electrical tools follow a panel's own demand profile", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("reports the panel under the profile it names, as its schedule prints it", () => {
    const b = referenceBuilding();
    const standard = h1(b);
    expect(standard.demand_profile).toBeUndefined();
    b.ok({ type: "save_catalog_entry", entry: SAVED } as never);
    set(b, { "electrical.demand_profile": "project.h1", "electrical.demand_profile_reason": "Made-up test reason" });
    const own = h1(b);
    expect(own.demand_profile).toMatchObject({ profile: "project.h1", used: true });
    expect(own.rules).toBe("H1 lab demand");
    expect(own.demand_va).not.toBe(standard.demand_va);
    expect(printedDemand(b)).toContain((own.demand_va / 1000).toFixed(2));
    // The schedule read names the rules its footer printed under.
    const report = formScheduleReport(b.head, form());
    expect(report.rules).toBe("H1 lab demand");
    expect(report.footer).toContain("H1 lab demand");

    const rules = connectedLoadsOnly("I.S. 10101 2020");
    const advisory = describeElectrical(b.head, rules, rules.label, "H1", false);
    expect(advisory.code).toMatch(/^Default/);
    expect(advisory.nodes?.[0]?.code_note).toMatch(/Advisory comparison.*H1 lab demand.*I.S. 10101/);
  });

  it("says why when the panel's profile can't be used", () => {
    const b = referenceBuilding();
    b.ok({ type: "save_catalog_entry", entry: { ...SAVED, profile: { ...SAVED.profile, base: "missing.base" } } } as never);
    set(b, { "electrical.demand_profile": "project.h1", "electrical.demand_profile_reason": "Made-up test reason" });
    const refused = h1(b);
    expect(refused.demand_refused).toContain("missing.base");
    expect(refused.demand_profile).toMatchObject({ used: false });
    const report = formScheduleReport(b.head, form());
    expect(report.footer).toContain(report.rules);
    expect(report.rules).toContain("can't be used");
  });
});

describe("the panel report with a load missing below (#1215)", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("marks the totals as recorded only, names the gap and gives no sizing until it is filled", () => {
    const b = referenceBuilding();
    const node = (panel: string) => (describeElectrical(b.head, necElectricalRules("2023"), "NEC 2023", panel, true) as { nodes: Record<string, unknown>[] }).nodes[0]!;
    const before = node("MDP");
    expect(before.sizing_a).toBeGreaterThan(0);
    b.place("u", "receptacle", { voltage: 120 }, "U-1");
    b.ok({ type: "create_service_link", linkId: "c-u", sourceId: "l1", positions: [17], members: [{ elementId: "u" }] });
    expect(node("MDP")).toMatchObject({
      incomplete: true,
      missing_load_count: 1,
      missing_loads: [{ circuit_id: "c-u", element_ids: ["u"], says: "L1-17: U-1 has no load to count" }],
      connected_va: before.connected_va,
      demand_va: before.demand_va,
      sizing_va: null,
      sizing_a: null,
      minimum_device_a: null,
      capacity: { limit_a: null, headroom_a: null },
      circuits: expect.arrayContaining([expect.objectContaining({ circuit_id: "f-t1", incomplete: true })]),
    });
    // H1's own load is complete: its sizing stays, and only the shared supply's spare is unknown.
    expect(node("H1")).toMatchObject({ missing_load_count: 1, sizing_a: expect.any(Number), capacity: { headroom_a: null } });
    expect(node("H1")).not.toHaveProperty("incomplete");
    b.ok({ type: "set_parameters", id: "u", scope: "instance", values: { load_va: 0 } });
    expect(node("MDP")).toEqual({ ...before, circuits: node("MDP").circuits });
  });
});
