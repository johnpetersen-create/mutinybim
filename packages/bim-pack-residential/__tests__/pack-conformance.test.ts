/** @jest-environment node */
import {
  PackSet,
  installedFirstPartyPacks,
  packFieldRegistry,
  runPackCalc,
  runPackConformance,
  PACK_READ_POINT,
  PROVISION_SET_POINT,
} from "@permitzip/bim-pack";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import {
  addOnPack,
  ARCH_SHARED_PARAM,
  IRC_2021_PROVISION_SET_ID,
  RESIDENTIAL_CALC,
  RESIDENTIAL_CODE_VOCABULARY_ID,
  RESIDENTIAL_LINT,
  RESIDENTIAL_PACK,
  RESIDENTIAL_READ,
} from "../src";
import pkg from "../package.json";

const EMPTY_MODEL: ModelState = {
  modelId: "res-conformance",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("bim-pack-residential conformance", () => {
  it("passes runPackConformance with zero problems and aligned package/manifest version", () => {
    const result = runPackConformance(RESIDENTIAL_PACK);
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(addOnPack).toBe(RESIDENTIAL_PACK);
    expect(pkg.version).toBe(RESIDENTIAL_PACK.manifest.version);
  });

  it("requires only installed architecture pack (no unused struct dependency)", () => {
    const firstPartyIds = installedFirstPartyPacks().map((p) => p.manifest.id);
    expect(firstPartyIds).toContain("architecture");
    expect(RESIDENTIAL_PACK.manifest.requires).toEqual([{ id: "architecture", range: "*" }]);
  });

  it("registers parameter sets in the field registry without duplicating architecture keys", () => {
    const set = PackSet.create([...installedFirstPartyPacks(), RESIDENTIAL_PACK]);
    const fields = packFieldRegistry(set);
    expect(fields.field("arch.wall", "residential.cladding_system")).toBeDefined();
    expect(fields.field("arch.wall", "residential.wrb_roll_width_mm")).toBeDefined();
    expect(fields.field("arch.wall", "residential.corner_board_stock_length_mm")).toBeDefined();

    expect(fields.field("arch.window", "residential.head_flashing_specified")).toBeDefined();
    expect(fields.field("arch.window", "residential.net_clear_area_ft2")).toBeDefined();
    expect(fields.field("arch.window", ARCH_SHARED_PARAM.glazingTempered)).toBeDefined();
    expect(fields.field("arch.window", "residential.glazing_tempered")).toBeUndefined();
    expect(fields.field("arch.wall", "residential.is_external")).toBeUndefined();
  });

  it("registers IRC 2021 screening provision set on PROVISION_SET_POINT", () => {
    const set = PackSet.create([...installedFirstPartyPacks(), RESIDENTIAL_PACK]);
    const rows = set
      .items(PROVISION_SET_POINT)
      .filter((r) => r.vocabulary === RESIDENTIAL_CODE_VOCABULARY_ID);
    expect(rows.map((r) => r.set.id)).toContain(IRC_2021_PROVISION_SET_ID);
  });

  it("registers envelope_takeoff pack read and refuses malformed input cleanly", () => {
    const set = PackSet.create([...installedFirstPartyPacks(), RESIDENTIAL_PACK]);
    const read = set.items(PACK_READ_POINT).find((r) => r.id === RESIDENTIAL_READ.envelopeTakeoff);
    expect(read).toBeDefined();
    const bad = read?.run(EMPTY_MODEL, { exposureMm: -10, unknownKey: true });
    expect(bad).toMatchObject({ refused: expect.stringContaining("exposureMm") });
  });

  it("runs both calc worked examples cleanly through runPackCalc", () => {
    const set = PackSet.create([...installedFirstPartyPacks(), RESIDENTIAL_PACK]);
    const cladding = runPackCalc(set, {
      calc: RESIDENTIAL_CALC.claddingOrder,
      inputs: {
        cladding_system: "lap_siding",
        wall_length_ft: 20,
        wall_height_ft: 9,
        exposure_in: 7,
        stock_length_ft: 12,
        wrb_roll_width_ft: 9,
        wrb_roll_length_ft: 100,
        openings: [{ id: "W1", opening_type: "window", offset_ft: 10, width_in: 36, height_in: 48, sill_in: 36 }],
      },
    });
    expect(cladding.ok).toBe(true);
    if (!cladding.ok) return;
    const value = (key: string) => cladding.run.values.find((v) => v.key === key)?.value;
    // 10 whole courses as 12 ft and 8 ft pieces, and 6 beside the window as two 8.5 ft pieces each, one piece to a plank.
    expect([value("lap_planks"), value("wrb_rolls"), value("net_area")]).toEqual([32, 1, 168]);
    expect(cladding.run.steps.find((s) => s.label === "Values to verify")?.detail).toContain("verify");

    const deck = runPackCalc(set, {
      calc: RESIDENTIAL_CALC.deckLedgerPrescriptive,
      inputs: {
        deck_joist_span_ft: 10,
        fastener_capacity_lbf: 625,
        fastener_label: "1/2 in. through-bolt (stated)",
        max_joist_span_ft: 14,
        max_fastener_spacing_in: 36,
        ledger_band_depth_in: 9.25,
        ledger_length_ft: 16,
      },
    });
    expect(deck.ok).toBe(true);
  });

  it("declares the six envelope and IRC rules under the residential namespace", () => {
    const set = PackSet.create([...installedFirstPartyPacks(), RESIDENTIAL_PACK]);
    expect(Object.values(RESIDENTIAL_LINT)).toHaveLength(6);
    expect(RESIDENTIAL_PACK.contributions.some((c) => c.pointId === "lint.rule")).toBe(true);
    expect(set.packs.some((p) => p.manifest.id === "residential")).toBe(true);
  });
});
