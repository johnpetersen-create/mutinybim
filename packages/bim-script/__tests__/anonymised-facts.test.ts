/**
 * @jest-environment node
 *
 * #2299 first slice: local-only anonymised model fact sheet (`documents.anonymisedFacts`).
 * Verifies coarse banding, zero sentinel PII/ID/geometry/address/price leakage,
 * fail-closed re-identification refusals, withheld inventory, canonical JSON +
 * SHA-384 determinism, partial-slice refusal, option validation, and discovery.
 */
import { sha384Digest, utf8Bytes } from "@permitzip/bim-authorship";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import {
  ANONYMISED_FACTS_SCHEMA,
  ANONYMISED_WITHHELD_CATEGORIES,
  building,
  defineScript,
  documents,
  runScript,
  searchReference,
  sliceModel,
  units,
  type AnonymisedFactsReport,
} from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const { m, mm } = units;
const rectM = (x0: number, y0: number, x1: number, y1: number) => [
  { x: m(x0), y: m(y0) },
  { x: m(x1), y: m(y0) },
  { x: m(x1), y: m(y1) },
  { x: m(x0), y: m(y1) },
];

type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];

function baseModel(modelId = "test-model", elements: Record<string, BimElement> = {}): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0, buildingStory: true } as unknown as BimElement;
  return {
    modelId,
    revision: 7 as Revision,
    elements: { L1: level, ...elements },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

async function runOn(
  model: ModelState,
  body: (ctx: Ctx) => void,
  reads: Parameters<typeof defineScript>[0]["reads"] = { all: true },
  areaOnly = false,
) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  return runScript(script, {
    slice: sliceModel(model, reads, [], FEATURES, {}, areaOnly ? { areaOnly: true } : {}),
    values: {},
    scriptHash: "sha256:anonymised-facts-test",
  });
}

function buildTypicalOffice(ctx: Ctx, widthM = 30, depthM = 20): void {
  building.floor(ctx, { level: "L1", points: rectM(0, 0, widthM, depthM), thickness: mm(200), occupancy: "office" });
  building.walls(ctx, { level: "L1", points: rectM(0, 0, widthM, depthM), closed: true, thickness: mm(200), height: m(3.5) });
}

describe("documents.anonymisedFacts (#2299 first slice)", () => {
  beforeAll(() => {
    installFirstPartyAddOns();
  });

  it("emits deterministic coarse-banded facts, canonical JSON, SHA-384 digest, and full withheld inventory", async () => {
    let report: AnonymisedFactsReport | undefined;
    const out = await runOn(baseModel(), (ctx) => {
      const l2 = building.level(ctx, { name: "Level 2", elevation: m(4), buildingStory: true });
      building.level(ctx, { name: "Roof", elevation: m(8), buildingStory: false });
      // Two 30m x 20m floors = 1,200 m2 total (band: 1000_to_5000_m2), 2 storeys (band: 2_to_3).
      building.floor(ctx, { level: "L1", points: rectM(0, 0, 30, 20), thickness: mm(200), occupancy: "office" });
      building.floor(ctx, { level: l2, points: rectM(0, 0, 30, 20), thickness: mm(200), occupancy: "retail" });
      building.walls(ctx, { level: "L1", points: rectM(0, 0, 30, 20), closed: true, thickness: mm(200), height: m(4) });
      building.walls(ctx, { level: l2, points: rectM(0, 0, 30, 20), closed: true, thickness: mm(200), height: m(4) });
      report = documents.anonymisedFacts(ctx, {
        region: "US-Northeast",
        siteEui: units.of("energy_use_intensity", 40, "kBtu/ft2.yr"), // ~126.2 kWh/m2.yr -> 100_to_150_kwh_m2_yr
        includeFindingsSummary: true,
      });
      ctx.report("done", true);
    });

    expect(out.report?.length).toBe(1);
    expect(report).toBeDefined();
    expect(report!.schema).toBe(ANONYMISED_FACTS_SCHEMA);
    expect(report!.reidentificationRisk).toBe("low");
    expect(report!.refusalReasons).toEqual([]);
    expect(report!.facts).toEqual({
      schema: ANONYMISED_FACTS_SCHEMA,
      buildingType: "mixed_use", // 50% office + 50% retail inferred coarsely
      region: "US-Northeast",
      grossAreaBand: "1000_to_5000_m2",
      areaByUseBands: {
        office: "250_to_1000_m2",
        retail: "250_to_1000_m2",
      },
      storeyBand: "2_to_3",
      assemblyTypeCountBand: "0",
      assemblyCountsByCategory: {},
      elementCountBandsByClass: {
        slab: "1_to_9",
        wall: "1_to_9",
      },
      siteEuiBand: "100_to_150_kwh_m2_yr",
      findingsSummary: {
        error: expect.any(String),
        warning: expect.any(String),
        info: expect.any(String),
      },
    });

    expect(report!.json).not.toBeNull();
    expect(JSON.parse(report!.json!)).toEqual(report!.facts);
    expect(report!.digest).toBe(sha384Digest(utf8Bytes(report!.json!)));
    expect(report!.digest).toMatch(/^sha384:[0-9a-f]{96}$/);

    // Verify all required withheld categories are reported.
    const withheldFields = report!.withheld.map((w) => w.field);
    expect(withheldFields).toEqual(ANONYMISED_WITHHELD_CATEGORIES.map((w) => w.field));
    expect(withheldFields).toEqual(
      expect.arrayContaining([
        "geometry_and_coordinates",
        "names_and_identities",
        "site_location_and_crs",
        "identifiers_and_links",
        "free_text_and_notes",
        "pricing_and_cost_books",
        "exact_quantities",
      ]),
    );
  });

  it("supports bare kWh/m2.yr siteEui, explicit null siteEui, and recorded energy analysis results without running a solver", async () => {
    const energyRecord = {
      id: "ar-energy-1",
      version: 1,
      authoredRev: {},
      kind: "analysis_result",
      subjectId: "site",
      analysis: "energy.annual",
      engine: "energyplus",
      engineVersion: "24.2",
      ranAt: "2026-10-01T00:00:00Z",
      inputDigest: "sha256:" + "0".repeat(64),
      watchedIds: [],
      values: [{ quantity: "site_eui", value: 185, unit: "kWh/m2.yr" }],
    } as unknown as BimElement;

    let fromBare: AnonymisedFactsReport | undefined;
    let fromNull: AnonymisedFactsReport | undefined;
    let fromRecorded: AnonymisedFactsReport | undefined;
    let fromMeasureSi: AnonymisedFactsReport | undefined;

    await runOn(baseModel("eui-model", { "ar-energy-1": energyRecord }), (ctx) => {
      buildTypicalOffice(ctx);
      fromBare = documents.anonymisedFacts(ctx, { siteEui: 72 });
      fromNull = documents.anonymisedFacts(ctx, { siteEui: null });
      fromMeasureSi = documents.anonymisedFacts(ctx, { siteEui: units.of("energy_use_intensity", 310, "kWh/m2.yr") });
      fromRecorded = documents.anonymisedFacts(ctx);
      ctx.report("ok", true);
    });

    expect(fromBare!.facts!.siteEuiBand).toBe("50_to_100_kwh_m2_yr");
    expect(fromNull!.facts!.siteEuiBand).toBeNull();
    expect(fromMeasureSi!.facts!.siteEuiBand).toBe("250_to_400_kwh_m2_yr");
    // Recorded result with empty watchedIds may be current or stale depending on fingerprint; either way it never crashes and emits a valid band or null.
    expect(fromRecorded!.reidentificationRisk).toBe("low");
    expect([null, "150_to_250_kwh_m2_yr"]).toContain(fromRecorded!.facts!.siteEuiBand);
  });

  it("leaks ZERO sentinel PII, names, IDs, addresses, URLs, notes, prices, or coordinates", async () => {
    const sentinels = [
      "SENTINEL",
      "ACME-CORP-CLIENT",
      "742-EVERGREEN-TERRACE",
      "02101",
      "BOARDROOM-SECRET",
      "SECRET-CUSTOM-LAB",
      "COST-9876543",
      "SPEC-URL-TOKEN",
      "PRIVATE-INTERNAL-MEMO",
      "PUBLIC-PROJECT-MEMO",
      "CUSTOM-WALL-ASSEMBLY-X",
      "SHEET-A101-SECRET",
      "412345",
      "EPSG:26986",
    ];

    const secretElements: Record<string, BimElement> = {
      "SENTINEL-LVL-1": {
        id: "SENTINEL-LVL-1",
        version: 1,
        authoredRev: {},
        kind: "level",
        name: "SENTINEL ACME-CORP-CLIENT Level 1",
        elevationMm: 0,
        buildingStory: true,
      } as unknown as BimElement,
      "SENTINEL-SITE": {
        id: "SENTINEL-SITE",
        version: 1,
        authoredRev: {},
        kind: "site",
        address: "742-EVERGREEN-TERRACE 02101",
        crs: "EPSG:26986",
        latitude: 42.3601,
        longitude: -71.0589,
      } as unknown as BimElement,
      "SENTINEL-ETYPE": {
        id: "SENTINEL-ETYPE",
        version: 1,
        authoredRev: {},
        kind: "element_type",
        name: "CUSTOM-WALL-ASSEMBLY-X",
        forKinds: ["wall"],
        values: {
          cutSheetUrl: "https://example.com/SPEC-URL-TOKEN.pdf",
          unitCost: "COST-9876543",
        },
        publicNote: "PUBLIC-PROJECT-MEMO",
        privateNote: "PRIVATE-INTERNAL-MEMO",
      } as unknown as BimElement,
      "SENTINEL-SHEET": {
        id: "SENTINEL-SHEET",
        version: 1,
        authoredRev: {},
        kind: "sheet",
        number: "SHEET-A101-SECRET",
        name: "ACME-CORP-CLIENT Floor Plan",
        viewIds: [],
      } as unknown as BimElement,
    };

    const model: ModelState = {
      modelId: "SENTINEL-MODEL-ACME-CORP-CLIENT",
      revision: 42 as Revision,
      elements: secretElements,
      connections: [],
      settings: DEFAULT_SETTINGS,
    };

    let allowedReport: AnonymisedFactsReport | undefined;
    let refusedRegionReport: AnonymisedFactsReport | undefined;
    let refusedTypeReport: AnonymisedFactsReport | undefined;

    await runOn(model, (ctx) => {
      // Coordinates deliberately contain sentinel digits 412345.
      const x0 = mm(412345);
      const y0 = mm(412345);
      const x1 = mm(412345 + 25_000);
      const y1 = mm(412345 + 20_000);
      const pts = [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ];
      building.floor(ctx, {
        id: "SENTINEL-SLAB-1",
        level: "SENTINEL-LVL-1",
        points: pts,
        thickness: mm(200),
        occupancy: "SECRET-CUSTOM-LAB",
        values: {
          "custom.client_name": "ACME-CORP-CLIENT",
          "custom.cost_note": "COST-9876543",
          "custom.spec_link": "https://example.com/SPEC-URL-TOKEN.pdf",
        },
      });
      building.walls(ctx, {
        level: "SENTINEL-LVL-1",
        points: pts,
        closed: true,
        thickness: mm(200),
        height: m(3.5),
      });
      building.space(ctx, {
        id: "SENTINEL-SPACE-1",
        level: "SENTINEL-LVL-1",
        name: "BOARDROOM-SECRET",
        number: "SENTINEL-101",
        outline: pts,
      });

      allowedReport = documents.anonymisedFacts(ctx, { region: "US-Northeast", includeFindingsSummary: true });
      refusedRegionReport = documents.anonymisedFacts(ctx, { region: "742-EVERGREEN-TERRACE 02101" });
      refusedTypeReport = documents.anonymisedFacts(ctx, { buildingType: "ACME-CORP-CLIENT HQ" });
      ctx.report("checked", true);
    });

    expect(allowedReport!.reidentificationRisk).toBe("low");
    // Unrecognised custom occupancy label collapses to "other" instead of leaking!
    expect(allowedReport!.facts!.areaByUseBands).toEqual({ other: "250_to_1000_m2" });
    expect(allowedReport!.facts!.buildingType).toBe("unspecified");
    expect(allowedReport!.facts!.assemblyTypeCountBand).toBe("1_to_9");
    expect(allowedReport!.facts!.assemblyCountsByCategory).toEqual({ wall: "1_to_9" });

    // Refused reports must NEVER echo rejected region/buildingType inputs either.
    expect(refusedRegionReport!.reidentificationRisk).toBe("refused");
    expect(refusedTypeReport!.reidentificationRisk).toBe("refused");

    const serializedAll = JSON.stringify({
      allowed: allowedReport,
      refusedRegion: refusedRegionReport,
      refusedType: refusedTypeReport,
    });

    for (const s of sentinels) {
      expect(serializedAll).not.toContain(s);
    }
  });

  it("fails closed on stub/empty models, specific regions, non-allowlisted buildingTypes, megaprojects, high-rises, supertalls, and large specialty buildings", async () => {
    // 1. Empty model (0 area, 0 physical elements)
    let emptyReport: AnonymisedFactsReport | undefined;
    await runOn(baseModel(), (ctx) => {
      emptyReport = documents.anonymisedFacts(ctx);
      ctx.report("done", true);
    });
    expect(emptyReport!.reidentificationRisk).toBe("refused");
    expect(emptyReport!.facts).toBeNull();
    expect(emptyReport!.json).toBeNull();
    expect(emptyReport!.digest).toBeNull();
    expect(emptyReport!.refusalReasons.length).toBeGreaterThanOrEqual(2);
    expect(emptyReport!.withheld.length).toBe(ANONYMISED_WITHHELD_CATEGORIES.length);

    // 2. Specific regions & non-allowlisted buildingType
    for (const badRegion of ["123 Main St 02101", "Boston, MA", "02101", "42.3601,-71.0589", "US-MA", ""]) {
      let r: AnonymisedFactsReport | undefined;
      await runOn(baseModel(), (ctx) => {
        buildTypicalOffice(ctx);
        r = documents.anonymisedFacts(ctx, { region: badRegion });
        ctx.report("done", true);
      });
      expect(r!.reidentificationRisk).toBe("refused");
      expect(r!.facts).toBeNull();
      expect(r!.json).toBeNull();
      expect(r!.digest).toBeNull();
      expect(r!.refusalReasons.some((msg) => /region/i.test(msg))).toBe(true);
    }

    let badTypeReport: AnonymisedFactsReport | undefined;
    await runOn(baseModel(), (ctx) => {
      buildTypicalOffice(ctx);
      badTypeReport = documents.anonymisedFacts(ctx, { buildingType: "Acme Corporate Tower" });
      ctx.report("done", true);
    });
    expect(badTypeReport!.reidentificationRisk).toBe("refused");
    expect(badTypeReport!.facts).toBeNull();
    expect(badTypeReport!.refusalReasons.join(" ")).not.toContain("Acme");

    // 3. Megaproject >= 50,000 m2 + region -> refused; region: null -> allowed
    let megaWithRegion: AnonymisedFactsReport | undefined;
    let megaNoRegion: AnonymisedFactsReport | undefined;
    await runOn(baseModel(), (ctx) => {
      buildTypicalOffice(ctx, 250, 220); // 55,000 m2
      megaWithRegion = documents.anonymisedFacts(ctx, { region: "US-South", buildingType: "warehouse" });
      megaNoRegion = documents.anonymisedFacts(ctx, { region: null, buildingType: "warehouse" });
      ctx.report("done", true);
    });
    expect(megaWithRegion!.reidentificationRisk).toBe("refused");
    expect(megaWithRegion!.facts).toBeNull();
    expect(megaNoRegion!.reidentificationRisk).toBe("low");
    expect(megaNoRegion!.facts!.grossAreaBand).toBe(">=50000_m2");
    expect(megaNoRegion!.facts!.region).toBeNull();

    // 4. High-rise >= 20 storeys + region -> refused; region: null -> allowed
    const highRiseElements: Record<string, BimElement> = {};
    for (let i = 2; i <= 20; i++) {
      highRiseElements[`L${i}`] = {
        id: `L${i}`,
        version: 1,
        authoredRev: {},
        kind: "level",
        name: `Level ${i}`,
        elevationMm: (i - 1) * 3500,
        buildingStory: true,
      } as unknown as BimElement;
    }
    let hiWithRegion: AnonymisedFactsReport | undefined;
    let hiNoRegion: AnonymisedFactsReport | undefined;
    await runOn(baseModel("hi-rise", highRiseElements), (ctx) => {
      buildTypicalOffice(ctx, 20, 20);
      hiWithRegion = documents.anonymisedFacts(ctx, { region: "US-West", buildingType: "office" });
      hiNoRegion = documents.anonymisedFacts(ctx, { region: null, buildingType: "office" });
      ctx.report("done", true);
    });
    expect(hiWithRegion!.reidentificationRisk).toBe("refused");
    expect(hiNoRegion!.reidentificationRisk).toBe("low");
    expect(hiNoRegion!.facts!.storeyBand).toBe(">=20");

    // 5. Supertall >= 40 storeys -> refused even without region
    const supertallElements: Record<string, BimElement> = {};
    for (let i = 2; i <= 40; i++) {
      supertallElements[`L${i}`] = {
        id: `L${i}`,
        version: 1,
        authoredRev: {},
        kind: "level",
        name: `Level ${i}`,
        elevationMm: (i - 1) * 3500,
        buildingStory: true,
      } as unknown as BimElement;
    }
    let supertallReport: AnonymisedFactsReport | undefined;
    await runOn(baseModel("supertall", supertallElements), (ctx) => {
      buildTypicalOffice(ctx, 20, 20);
      supertallReport = documents.anonymisedFacts(ctx, { region: null, buildingType: "office" });
      ctx.report("done", true);
    });
    expect(supertallReport!.reidentificationRisk).toBe("refused");
    expect(supertallReport!.facts).toBeNull();

    // 6. Rare specialty typology (healthcare / civic) >= 10,000 m2 + region -> refused; < 10,000 m2 + region -> allowed
    let largeCivicWithRegion: AnonymisedFactsReport | undefined;
    let smallCivicWithRegion: AnonymisedFactsReport | undefined;
    await runOn(baseModel(), (ctx) => {
      buildTypicalOffice(ctx, 110, 100); // 11,000 m2
      largeCivicWithRegion = documents.anonymisedFacts(ctx, { region: "UK", buildingType: "civic" });
      ctx.report("done", true);
    });
    await runOn(baseModel(), (ctx) => {
      buildTypicalOffice(ctx, 50, 40); // 2,000 m2
      smallCivicWithRegion = documents.anonymisedFacts(ctx, { region: "UK", buildingType: "civic" });
      ctx.report("done", true);
    });
    expect(largeCivicWithRegion!.reidentificationRisk).toBe("refused");
    expect(smallCivicWithRegion!.reidentificationRisk).toBe("low");
  });

  it("is deterministic across repeated calls and element insertion order", async () => {
    let first: AnonymisedFactsReport | undefined;
    let second: AnonymisedFactsReport | undefined;
    await runOn(baseModel("model-a"), (ctx) => {
      building.floor(ctx, { level: "L1", points: rectM(0, 0, 25, 20), thickness: mm(200), occupancy: "office" });
      building.floor(ctx, { level: "L1", points: rectM(25, 0, 45, 20), thickness: mm(200), occupancy: "retail" });
      building.walls(ctx, { level: "L1", points: rectM(0, 0, 45, 20), closed: true, thickness: mm(200), height: m(3.5) });
      first = documents.anonymisedFacts(ctx, { region: "EU-Central" });
      ctx.report("ok", true);
    });
    await runOn(baseModel("different-model-id-z"), (ctx) => {
      // Reverse insertion order and completely different modelId/coordinates!
      building.walls(ctx, { level: "L1", points: rectM(100, 100, 145, 120), closed: true, thickness: mm(200), height: m(3.5) });
      building.floor(ctx, { level: "L1", points: rectM(125, 100, 145, 120), thickness: mm(200), occupancy: "retail" });
      building.floor(ctx, { level: "L1", points: rectM(100, 100, 125, 120), thickness: mm(200), occupancy: "office" });
      second = documents.anonymisedFacts(ctx, { region: "EU-Central" });
      ctx.report("ok", true);
    });
    expect(first!.json).toBe(second!.json);
    expect(first!.digest).toBe(second!.digest);
  });

  it("refuses partial slices, unknown options, and invalid option types", async () => {
    const partialTarget = baseModel("partial-model", {
      "extra-slab": {
        id: "extra-slab",
        version: 1,
        authoredRev: {},
        kind: "slab",
        levelId: "L1",
        outline: [
          { x: 0, y: 0 },
          { x: 10000, y: 0 },
          { x: 10000, y: 10000 },
          { x: 0, y: 10000 },
        ],
        thicknessMm: 200,
      } as unknown as BimElement,
    });
    await expect(
      runOn(
        partialTarget,
        (ctx) => {
          documents.anonymisedFacts(ctx);
        },
        { levels: true },
      ),
    ).rejects.toThrow(/reads: \{ all: true \}/);

    await expect(
      runOn(
        baseModel(),
        (ctx) => {
          documents.anonymisedFacts(ctx);
        },
        { all: true },
        true,
      ),
    ).rejects.toThrow(/whole model/i);

    await expect(
      runOn(baseModel(), (ctx) => {
        documents.anonymisedFacts(ctx, { regoin: "US-Northeast" } as never);
      }),
    ).rejects.toThrow(/regoin.*region/);

    await expect(
      runOn(baseModel(), (ctx) => {
        documents.anonymisedFacts(ctx, { siteEui: -10 });
      }),
    ).rejects.toThrow(/siteEui/);

    await expect(
      runOn(baseModel(), (ctx) => {
        documents.anonymisedFacts(ctx, { siteEui: units.m(10) });
      }),
    ).rejects.toThrow(/energy_use_intensity/);

    await expect(
      runOn(baseModel(), (ctx) => {
        documents.anonymisedFacts(ctx, { includeFindingsSummary: "yes" as never });
      }),
    ).rejects.toThrow(/boolean/);
  });

  it("is discoverable via reference search without regressing documents.underlays discovery", () => {
    for (const q of ["anonymised model facts", "precedent fact sheet", "re-identification check"]) {
      const hits = searchReference(q, 5).map((h) => h.name);
      expect(hits[0]).toBe("documents.anonymisedFacts");
    }
    const underlayHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(underlayHits).toContain("documents.underlays");
  });
});
