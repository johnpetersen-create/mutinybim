/**
 * @jest-environment node
 *
 * Issue #318 — Exterior Site Lighting Photometrics (Electrical Pack):
 * - Built-in full-cutoff U0 IES distributions (`site_area_pole_type3_led`,
 *   `site_area_pole_type5_led`, `exterior_wall_pack_led`)
 * - Direct point-by-point exterior grid on parking/drive/sidewalk zones
 * - 3D building shadow occlusion blocking direct light behind building footprint
 * - Property-line spill-light evaluation & `electrical.exterior_light_trespass` lint
 * - Registered `electrical.photometrics_site` calc & Exterior Luminaire Schedule form
 */
import {
  builtinFormTemplate,
  DEFAULT_SETTINGS,
  evaluateFormSchedule,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { PackSet, runPackCalc, runPackLint } from "@permitzip/bim-pack";
import {
  ELECTRICAL_PACK,
  PHOTOMETRIC_FORM_ROWS,
  builtinIesProfile,
  evaluateExteriorSitePhotometrics,
  parseIesFile,
} from "../src";

const FT = 304.8;
const pt = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });
const ELEC_SET = PackSet.create([ELECTRICAL_PACK]);

function runCmds(model: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(
    () => true,
    () => {
      let m = model;
      for (const cmd of cmds) {
        const res = executeCommand(m, cmd);
        if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.code} — ${res.error.message}`);
        m = res.model;
      }
      return m;
    },
  );
}

function exteriorLightingModel(poleXFt: number, poleYFt: number, profile = "site_area_pole_type3_led"): ModelState {
  const initial: ModelState = {
    modelId: "ext-phot-318-test",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  return runCmds(initial, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element_type", typeId: "type-slab-ext", name: "Building Slab", forKinds: ["slab"], values: {} },
    { type: "create_element_type", typeId: "type-wall-ext", name: "Exterior Wall", forKinds: ["wall"], values: {} },
    {
      type: "save_part_types",
      types: [{
        typeId: "t-ext-pole",
        definition: {
          familyName: "Exterior Site Light Pole",
          typeName: "20 ft Type III Full-Cutoff LED",
          category: "lighting_fixture",
          hosting: "floor",
          typeParams: [],
          typeValues: {},
          instanceParams: [],
          connectors: [],
          geometry: [{ kind: "cylinder", center: [0, 0, 3000], radius: 80, height: 6000, axis: "z" }],
          symbol: [{ kind: "circle", center: [0, 0], radius: 300 }],
          tagFields: ["mark"],
          source: { kind: "builtin", libraryVersion: "test" },
        },
      }],
    },
    // Building slab + 24 ft exterior walls at (40..100 x 40..80) to cast 3D building shadows
    {
      type: "create_element",
      elementId: "slab-1",
      levelId: "L1",
      kind: "slab",
      typeId: "type-slab-ext",
      placement: { kind: "area", outline: [pt(40, 40), pt(100, 40), pt(100, 80), pt(40, 80)] },
      size: { thicknessMm: 150 },
    },
    {
      type: "create_element",
      elementId: "wall-s",
      levelId: "L1",
      kind: "wall",
      typeId: "type-wall-ext",
      placement: { kind: "line", start: pt(40, 40), end: pt(100, 40) },
      size: { heightMm: Math.round(24 * FT), thicknessMm: 250 },
    },
    {
      type: "create_element",
      elementId: "wall-n",
      levelId: "L1",
      kind: "wall",
      typeId: "type-wall-ext",
      placement: { kind: "line", start: pt(40, 80), end: pt(100, 80) },
      size: { heightMm: Math.round(24 * FT), thicknessMm: 250 },
    },
    {
      type: "create_element",
      elementId: "wall-w",
      levelId: "L1",
      kind: "wall",
      typeId: "type-wall-ext",
      placement: { kind: "line", start: pt(40, 40), end: pt(40, 80) },
      size: { heightMm: Math.round(24 * FT), thicknessMm: 250 },
    },
    {
      type: "create_element",
      elementId: "wall-e",
      levelId: "L1",
      kind: "wall",
      typeId: "type-wall-ext",
      placement: { kind: "line", start: pt(100, 40), end: pt(100, 80) },
      size: { heightMm: Math.round(24 * FT), thicknessMm: 250 },
    },
    // Parcel boundary zone (0..160 x 0..120)
    {
      type: "create_zone",
      zoneId: "parcel-ext",
      name: "Site Parcel",
      purpose: "civil.parcel",
      outline: { levelId: "L1", outline: [pt(0, 0), pt(160, 0), pt(160, 120), pt(0, 120)] },
    },
    // South parking bay (20..140 x 5..35)
    {
      type: "create_zone",
      zoneId: "park-ext",
      name: "South Parking Lot",
      purpose: "civil.parking_bay",
      outline: { levelId: "L1", outline: [pt(20, 5), pt(140, 5), pt(140, 35), pt(20, 35)] },
    },
    {
      type: "place_part",
      partId: "lp-1",
      typeId: "t-ext-pole",
      levelId: "L1",
      discipline: "electrical",
      position: pt(poleXFt, poleYFt),
      offsetMm: Math.round(20 * FT),
      rotationDeg: 0,
      mark: "LP-1",
      values: {
        "electrical.photometric_profile": profile,
        "electrical.rated_lumens": 14000,
        "electrical.input_watts": 100,
        "electrical.exterior_luminaire": true,
      },
    },
  ]);
}

describe("Phase 3 (#318) Exterior Site Photometrics (Electrical Pack)", () => {
  test("Built-in IES exterior distributions (Type III, Type V, Wall Pack) are full-cutoff (0 candela at 90°)", () => {
    for (const id of [
      "site_area_pole_type3_led",
      "site_area_pole_type5_led",
      "exterior_wall_pack_led",
    ]) {
      const profile = builtinIesProfile(id);
      expect(profile).not.toBeNull();
      const parsed = parseIesFile(profile!.iesText);
      expect(parsed.verticalAngles[parsed.verticalAngles.length - 1]).toBe(90);
      // Full-cutoff dark-sky: zero intensity at 90° horizontal across all azimuth planes
      for (const row of parsed.candela) {
        expect(row[row.length - 1]).toBe(0);
      }
    }
  });

  test("Interior-set full-cutoff pole passes property-line spill; boundary-edge pole triggers trespass lint", () => {
    // Well-setback pole at (80', 30') -> low spillover at y=0 property line
    const compliant = exteriorLightingModel(80, 30);
    const resOk = evaluateExteriorSitePhotometrics(compliant, { gridSpacingFt: 10, propertyLineSpacingFt: 10, maxPropertyLineFc: 0.5 });
    expect(resOk.totalExteriorLuminaires).toBe(1);
    expect(resOk.luminaires).toHaveLength(1);
    expect(resOk.overallAvgFc).toBeGreaterThan(0.5);

    // Pole placed right on the south property line (80', 2') -> exceeds 0.5 fc trespass limit!
    const trespass = exteriorLightingModel(80, 2);
    const resFail = evaluateExteriorSitePhotometrics(trespass, { gridSpacingFt: 10, propertyLineSpacingFt: 10, maxPropertyLineFc: 0.5 });
    expect(resFail.passSpillLight).toBe(false);
    expect(resFail.maxSpillFc).toBeGreaterThan(0.5);

    const findings = runPackLint(trespass, ELEC_SET);
    expect(findings.some((f) => f.rule === "electrical.site_spill_light")).toBe(true);

    // Registered calc and Exterior Luminaire Schedule form row
    const calcRes = runPackCalc(ELEC_SET, { calc: "electrical.photometrics_site", inputs: { gridSpacingFt: 15 }, model: compliant });
    expect(calcRes.ok).toBe(true);
    expect(PHOTOMETRIC_FORM_ROWS.some((r) => r.kind === "exterior_luminaire_schedule")).toBe(true);
  });

  test("a saved luminaire schedule switches the mounting height and heading together without changing the photometry", () => {
    const original = exteriorLightingModel(80, 30);
    const kind = "exterior_luminaire_schedule";
    const template = builtinFormTemplate(kind);
    // A saved template can have reordered columns and a custom label on the same field.
    const height = template.body.columns.find((c) => c.value === "{mh_ft}")!;
    const def = {
      kind,
      template: { ...template, body: { ...template.body, columns: [
        { ...height, heading: "HEIGHT (FT)" },
        { heading: "TYPE (FT)", value: "{type}" },
        ...template.body.columns,
      ] } },
    } as const;
    const before = evaluateFormSchedule(original, def);
    const metric = runCmds(original, [{ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }]);
    const after = evaluateFormSchedule(metric, def);
    expect(before.grid.headings).toEqual(expect.arrayContaining(["HEIGHT (FT)", "MH (FT)"]));
    expect(before.grid.rows[0]?.[0]).toBe("20.0'");
    expect(after.grid.headings).toEqual(expect.arrayContaining(["HEIGHT (M)", "MH (M)", "TYPE (FT)"]));
    expect(after.grid.rows[0]?.[0]).toBe("6.10 m");
    expect(after.grid.rows[0]?.[after.grid.headings.indexOf("MH (M)")]).toBe("6.10 m");
    expect(after.grid.rowIds).toEqual(before.grid.rowIds);
    expect(after.notes).toEqual(before.notes);
    expect(height.heading).toBe("MH (FT)");
    expect(evaluateExteriorSitePhotometrics(metric, { gridSpacingFt: 10 })).toEqual({
      ...evaluateExteriorSitePhotometrics(original, { gridSpacingFt: 10 }),
      elapsedMs: expect.any(Number),
    });
    const restored = runCmds(metric, [{ type: "set_model_unit_system", unitSystem: "imperial", expected: "metric" }]);
    expect(evaluateFormSchedule(restored, def)).toEqual(before);
  });

  test("3D building shadow occlusion blocks direct light behind building footprint", () => {
    const m = exteriorLightingModel(70, 20);
    const withShadows = evaluateExteriorSitePhotometrics(m, {
      gridSpacingFt: 10,
      includeBuildingShadows: true,
      zonesOnly: true,
      zones: [{ id: "z-north", name: "North Behind Building", outline: [pt(50, 90), pt(90, 90), pt(90, 110), pt(50, 110)] }],
    });
    const withoutShadows = evaluateExteriorSitePhotometrics(m, {
      gridSpacingFt: 10,
      includeBuildingShadows: false,
      zonesOnly: true,
      zones: [{ id: "z-north", name: "North Behind Building", outline: [pt(50, 90), pt(90, 90), pt(90, 110), pt(50, 110)] }],
    });
    expect(withShadows.overallAvgFc).toBe(0);
    expect(withoutShadows.overallAvgFc).toBeGreaterThan(0);
  });
});
