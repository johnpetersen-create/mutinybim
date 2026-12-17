/**
 * @jest-environment node
 *
 * Kernel tests for reusable `load_template` catalog records syncing linked `load_point`
 * instances across services, levels, and detailed typical groups (#656).
 */
import {
  asActorId,
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  freezeElements,
  loadPointFindings,
  loadPointLabel,
  loadPointQuantities,
  loadPointsOfTemplate,
  loadPointTotals,
  loadTemplateNames,
  loadTemplateOf,
  loadValueOf,
  modelSpaceLocator,
  planCommit,
  resolveLoadTemplate,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "../src";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";

const ACTOR = { id: asActorId("u-eng"), name: "Engineer", kind: "human" as const };
const NOW = () => "2026-12-07T00:00:00.000Z";

class Harness {
  head: ModelState;
  private seq = 0;

  constructor() {
    this.head = {
      modelId: "tpl-load-test",
      revision: asRevision(0),
      elements: freezeElements({}),
      connections: [],
      settings: DEFAULT_SETTINGS,
    };
  }

  submit(command: Command) {
    this.seq += 1;
    const d = withUpgradePolicy(() => true, () =>
      planCommit(
        this.head,
        [],
        {
          idempotencyKey: `req-${this.seq}`,
          baseRevision: this.head.revision,
          actor: ACTOR,
          command,
          clientSessionId: "sess-1",
        },
        NOW,
      ),
    );
    if (d.ok) this.head = d.model;
    return d;
  }

  ok(command: Command) {
    const d = this.submit(command);
    if (!d.ok) throw new Error(`${command.type} failed: ${d.error.message}`);
    return d;
  }
}

beforeAll(() => {
  installFirstPartyAddOns();
});

describe("load_template syncing linked load_point instances (#656)", () => {
  it("resolves multi-service template loads live, projects by service without double-counting, and propagates edits across 24 units", () => {
    const h = new Harness();
    h.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    h.ok({
      type: "save_connection_type",
      entry: {
        designator: "WC-1",
        trade: "plumbing",
        description: "Water closet, flush tank",
        quantities: { wsfu_cold: 2.2, wsfu_total: 2.2, dfu: 3 },
      },
    });
    h.ok({
      type: "save_connection_type",
      entry: {
        designator: "LAV-1",
        trade: "plumbing",
        description: "Lavatory",
        quantities: { wsfu_cold: 0.7, wsfu_hot: 0.7, wsfu_total: 1.0, dfu: 1 },
      },
    });
    h.ok({
      type: "save_catalog_entry",
      entry: {
        type: "load_template",
        key: "UNIT-1BR",
        name: "1-Bedroom Typical Unit",
        description: "Standard 1BR unit load profile",
        items: [
          { connectionType: "WC-1", count: 1 },
          { connectionType: "LAV-1", count: 1 },
          { count: 1, service: "power", label: "Unit electrical demand", values: { va: 11500 } },
        ],
      },
    });

    // Place 24 unit instances × 3 services (72 linked load points) with zero 3D fixture duplication
    const loads: Array<Record<string, unknown>> = [];
    for (let i = 1; i <= 24; i++) {
      loads.push(
        { id: `lp-u${i}-cw`, anchor: { kind: "none" }, templateKey: "UNIT-1BR", service: "cold_water", mark: `U${i}-CW` },
        { id: `lp-u${i}-san`, anchor: { kind: "none" }, templateKey: "UNIT-1BR", service: "sanitary", mark: `U${i}-SAN` },
        { id: `lp-u${i}-pwr`, anchor: { kind: "none" }, templateKey: "UNIT-1BR", service: "power", mark: `U${i}-PWR` },
      );
    }
    h.ok({ type: "create_load", loads } as Command);

    expect(loadPointsOfTemplate(h.head.elements, "UNIT-1BR")).toHaveLength(72);

    // Service projection prevents cross-service double-counting
    const cwBag = loadPointQuantities(h.head.elements, h.head.elements["lp-u1-cw"] as never);
    const sanBag = loadPointQuantities(h.head.elements, h.head.elements["lp-u1-san"] as never);
    const pwrBag = loadPointQuantities(h.head.elements, h.head.elements["lp-u1-pwr"] as never);
    expect(cwBag.wsfu_cold).toBeCloseTo(2.9, 4);
    expect(cwBag.dfu).toBeUndefined();
    expect(cwBag.va).toBeUndefined();
    expect(sanBag.dfu).toBeCloseTo(4, 4);
    expect(sanBag.wsfu_cold).toBeUndefined();
    expect(sanBag.va).toBeUndefined();
    expect(pwrBag.va).toBeCloseTo(11500, 4);
    expect(pwrBag.wsfu_cold).toBeUndefined();
    expect(pwrBag.dfu).toBeUndefined();

    // Whole-building rollups via loadValueOf across all 72 load points
    const locator = modelSpaceLocator(h.head.elements);
    const sumAll = (key: "wsfu_cold" | "dfu" | "va") =>
      loadPointsOfTemplate(h.head.elements, "UNIT-1BR").reduce(
        (acc, lp) => acc + loadValueOf(h.head.elements, lp, locator)[key],
        0,
      );
    expect(sumAll("wsfu_cold")).toBeCloseTo(24 * 2.9, 4);
    expect(sumAll("dfu")).toBeCloseTo(24 * 4, 4);
    expect(sumAll("va")).toBeCloseTo(24 * 11500, 4);

    // Update the template ONCE (add a second lavatory + upgrade range load to 14,500 VA)
    h.ok({
      type: "save_catalog_entry",
      entry: {
        type: "load_template",
        key: "UNIT-1BR",
        name: "1-Bedroom Typical Unit",
        description: "Updated with double vanity + upgraded range",
        items: [
          { connectionType: "WC-1", count: 1 },
          { connectionType: "LAV-1", count: 2 },
          { count: 1, service: "power", label: "Unit electrical demand", values: { va: 14500 } },
        ],
      },
    });

    // All 72 linked load points reflect the change immediately with zero stale copies
    expect(sumAll("wsfu_cold")).toBeCloseTo(24 * 3.6, 4);
    expect(sumAll("dfu")).toBeCloseTo(24 * 5, 4);
    expect(sumAll("va")).toBeCloseTo(24 * 14500, 4);
  });

  it("supports atomic rename rewriting templateKey on linked loads and refuses delete while linked", () => {
    const h = new Harness();
    h.ok({
      type: "save_catalog_entry",
      entry: {
        type: "load_template",
        key: "UNIT-A",
        name: "Unit Type A",
        description: "",
        items: [{ count: 1, service: "power", values: { va: 9000 } }],
      },
    });
    h.ok({
      type: "create_load",
      loads: [
        { id: "lp-a1", anchor: { kind: "none" }, templateKey: "UNIT-A", service: "power", mark: "A-101" },
        { id: "lp-a2", anchor: { kind: "none" }, templateKey: "UNIT-A", service: "power", mark: "A-201" },
      ],
    } as Command);

    // Delete is refused while linked loads exist
    const delRefused = h.submit({ type: "delete_catalog_entry", entryType: "load_template", name: "UNIT-A" });
    expect(delRefused.ok).toBe(false);

    // Atomic rename updates every linked load point
    h.ok({
      type: "save_catalog_entry",
      replaces: "UNIT-A",
      entry: {
        type: "load_template",
        key: "UNIT-A1",
        name: "Unit Type A1",
        description: "",
        items: [{ count: 1, service: "power", values: { va: 9500 } }],
      },
    });
    expect(loadTemplateOf(h.head.elements, "UNIT-A")).toBeNull();
    expect(loadTemplateOf(h.head.elements, "UNIT-A1")?.name).toBe("Unit Type A1");
    expect(loadPointsOfTemplate(h.head.elements, "UNIT-A1").map((l) => l.id).sort()).toEqual(["lp-a1", "lp-a2"]);
    expect(loadPointTotals(h.head.elements, h.head.elements["lp-a1"] as never).va).toBe(9500);
    expect(loadPointLabel(h.head.elements, h.head.elements["lp-a1"] as never)).toContain("Unit Type A1");

    // Clear templateKey on both loads, then delete succeeds cleanly
    h.ok({ type: "edit_load_point", loadId: "lp-a1", clearTemplateKey: true });
    h.ok({ type: "edit_load_point", loadId: "lp-a2", clearTemplateKey: true });
    expect(loadPointsOfTemplate(h.head.elements, "UNIT-A1")).toHaveLength(0);
    h.ok({ type: "delete_catalog_entry", entryType: "load_template", name: "UNIT-A1" });
    expect(loadTemplateOf(h.head.elements, "UNIT-A1")).toBeNull();
  });

  it("syncs live from a detailed sourceGroupId group (cycle-safe) and supports per-instance overrides and count multipliers", () => {
    const h = new Harness();
    h.ok({ type: "create_group", groupId: "grp-unit-b", name: "Detailed Unit B", color: "#3b82f6" });
    h.ok({
      type: "create_load",
      loads: [
        { id: "lp-src-1", anchor: { kind: "none" }, service: "sanitary", values: { dfu: 4 } },
        { id: "lp-src-2", anchor: { kind: "none" }, service: "power", values: { va: 6000 } },
      ],
    } as Command);
    h.ok({ type: "assign_elements_to_group", ids: ["lp-src-1", "lp-src-2"], groupId: "grp-unit-b" });

    h.ok({
      type: "save_catalog_entry",
      entry: {
        type: "load_template",
        key: "UNIT-B",
        name: "Unit B (From Detailed Group)",
        description: "",
        items: [],
        sourceGroupId: "grp-unit-b",
      },
    });

    // Stack tie-in representing 4 identical Unit B apartments on one riser + per-instance override
    h.ok({
      type: "create_load",
      loads: [
        {
          id: "lp-stack-b",
          anchor: { kind: "none" },
          templateKey: "UNIT-B",
          service: "sanitary",
          basis: "count",
          count: 4,
          mark: "STACK-B",
        },
        {
          id: "lp-penthouse-b",
          anchor: { kind: "none" },
          templateKey: "UNIT-B",
          service: "power",
          values: { va: 18000 },
          mark: "PH-B",
        },
      ],
    } as Command);

    const locator = modelSpaceLocator(h.head.elements);
    expect(loadValueOf(h.head.elements, h.head.elements["lp-stack-b"] as never, locator).dfu).toBe(16);
    expect(loadValueOf(h.head.elements, h.head.elements["lp-penthouse-b"] as never, locator).va).toBe(18000);

    // Edit the detailed unit group's load -> stack total updates live (4 * 6 = 24 DFU)
    h.ok({ type: "edit_load_point", loadId: "lp-src-1", values: { dfu: 6 } });
    expect(loadValueOf(h.head.elements, h.head.elements["lp-stack-b"] as never, locator).dfu).toBe(24);

    // Assigning a template-linked load into its own sourceGroupId must not recurse
    h.ok({ type: "assign_elements_to_group", ids: ["lp-stack-b"], groupId: "grp-unit-b" });
    expect(resolveLoadTemplate(h.head.elements, "UNIT-B", { service: "sanitary" })?.totals.dfu).toBe(6);

    // Missing template key produces a clean finding
    const orphaned = {
      ...h.head.elements,
      "lp-orphan": {
        id: asElementId("lp-orphan"),
        kind: "load_point" as const,
        version: 1,
        authoredRev: {},
        connectionType: "",
        templateKey: "NO-SUCH-TEMPLATE",
        values: {},
      },
    };
    expect(loadPointFindings(orphaned).some((f) => f.code === "load_template_missing")).toBe(true);
  });
});

describe("a load template keeps what its connections are, not only what they add up to (#1114)", () => {
  const build = () => {
    const h = new Harness();
    h.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    h.ok({ type: "save_connection_type", entry: { designator: "WC-1", trade: "plumbing", description: "Water closet, flush tank", quantities: { wsfu_cold: 2.2, wsfu_total: 2.2, dfu: 4, sizes: { cw: '1/2"', w: '3"', v: '2"' } } } });
    h.ok({ type: "save_connection_type", entry: { designator: "LAV-1", trade: "plumbing", description: "Lavatory", quantities: { wsfu_cold: 0.7, wsfu_hot: 0.7, wsfu_total: 1.0, dfu: 1, sizes: { cw: '3/8"', hw: '3/8"', w: '1-1/4"', v: '1-1/4"' } } } });
    h.ok({
      type: "save_catalog_entry",
      entry: {
        type: "load_template",
        key: "BATH",
        name: "Typical bath group",
        description: "Water closet, two lavatories and a tub",
        items: [
          { connectionType: "WC-1", count: 1 },
          { connectionType: "LAV-1", count: 2 },
          { count: 1, service: "sanitary", label: "Tub waste", values: { dfu: 2, sizes: { w: '1-1/2"' } } },
          { count: 1, service: "power", label: "Unit electrical demand", values: { va: 1500 } },
        ],
      },
    });
    h.ok({ type: "create_load", loads: [{ id: "lp-san", anchor: { kind: "none" }, templateKey: "BATH", service: "sanitary" }, { id: "lp-pwr", anchor: { kind: "none" }, templateKey: "BATH", service: "power" }] } as Command);
    return h;
  };

  it("fixture units add; the connection sizes are the largest of each kind among the items counted", () => {
    const h = build();
    const all = resolveLoadTemplate(h.head.elements, "BATH");
    expect(all?.bag.dfu).toBe(8);
    expect(all?.bag.sizes).toEqual({ cw: '1/2"', hw: '3/8"', w: '3"', v: '2"' });
    // A sanitary load point of the template reads its 3 in. waste connection like a plain water closet point would.
    expect(loadPointQuantities(h.head.elements, h.head.elements["lp-san"] as never).sizes?.w).toBe('3"');
    expect(loadPointTotals(h.head.elements, h.head.elements["lp-san"] as never).dfu).toBe(8);
  });

  it("pairs each sanitary size with its own quantity before multiplying by the item count", () => {
    const h = build();
    const rows: [string | undefined, number][] = [];
    loadTemplateNames(h.head.elements, "BATH", "sanitary", (sizes, values) => rows.push([sizes?.w, values.dfu]));
    expect(rows).toEqual([['3"', 4], ['1-1/4"', 1], ['1-1/2"', 2]]);
  });

  it("names what it stands for on a service: item labels and connection type descriptions", () => {
    const h = build();
    expect(loadTemplateNames(h.head.elements, "BATH", "sanitary")).toEqual(["Water closet, flush tank", "Lavatory", "Tub waste"]);
    expect(loadTemplateNames(h.head.elements, "BATH")).toEqual(["Water closet, flush tank", "Lavatory", "Tub waste", "Unit electrical demand"]);
    expect(loadTemplateNames(h.head.elements, "NOPE", "sanitary")).toEqual([]);
    expect(loadTemplateNames(h.head.elements, undefined)).toEqual([]);
  });

  it("control: an item that names another service adds neither its size nor its name", () => {
    const h = build();
    h.ok({
      type: "save_catalog_entry",
      entry: { type: "load_template", key: "LAVS", name: "Lavatory pair", description: "", items: [{ connectionType: "LAV-1", count: 2, service: "sanitary" }, { connectionType: "WC-1", count: 1, service: "cold_water" }] },
    });
    expect(resolveLoadTemplate(h.head.elements, "LAVS", { service: "sanitary" })?.bag.sizes?.w).toBe('1-1/4"');
    expect(loadTemplateNames(h.head.elements, "LAVS", "sanitary")).toEqual(["Lavatory"]);
  });
});
