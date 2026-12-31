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
  buildSheetSceneFor,
  builtinFormTemplate,
  sceneToSvg,
  DEFAULT_SETTINGS,
  evaluateFormSchedule,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { parts, units } from "@permitzip/bim-script";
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
          // This control is inserted at the 20 ft head. Its shaft extends down toward grade.
          geometry: [{ kind: "cylinder", center: [0, 0, -3000], radius: 80, height: 6000, axis: "z" }],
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
  test.each([true, false])("a script-built site light uses the head of its modeled body (building slab present: %s)", (slab) => {
    const { mm } = units;
    const product = parts.part("Sample product", { category: "lighting_fixture", type: "A1", hosting: "floor" });
    product.param("site", { label: "Location", value: "site" });
    product.cylinder({ diameter: mm(160), height: mm(5900) });
    product.box({ length: mm(450), width: mm(230), height: mm(100) }, { base: mm(5900) });
    const definition = product.build();
    expect(definition).toMatchObject({ geometry: [], model: { schema: 2 } });
    const original = exteriorLightingModel(80, 30);
    const pole = original.elements["t-ext-pole"];
    if (pole?.kind !== "part_type") throw new Error("Missing test pole");
    const bare = runCmds(original, [
      { type: "delete_elements", ids: slab ? ["lp-1"] : ["lp-1", "slab-1"], policy: "disconnect" },
      { type: "save_part_types", types: [
        { typeId: "site-product", definition },
        // A point marker must have geometry to be placed. Center it at the optical origin.
        { typeId: "point-source", definition: { ...pole.definition,
          geometry: [{ kind: "box", center: [0, 0, 0], size: [10, 10, 10] }] } },
      ] },
    ]);
    const at = (offsetMm: number, typeId = "site-product") => runCmds(bare, [{ type: "place_part", partId: "light", typeId,
      levelId: "L1", position: pt(80, 30), offsetMm, mark: "A1",
      values: { "electrical.rated_lumens": 14000, "electrical.photometric_profile": "site_area_pole_type3_led" } }]);
    const grounded = at(0);
    const result = evaluateExteriorSitePhotometrics(grounded);
    expect(result.luminaires).toMatchObject([{ mountingKind: "pole", mountingHeightFt: 19.7 }]);
    expect(result.overallAvgFc).toBeGreaterThan(0);
    expect(evaluateExteriorSitePhotometrics(original).luminaires[0]?.mountingHeightFt).toBe(20);
    const point = (heightMm: number) => evaluateExteriorSitePhotometrics(at(heightMm, "point-source"));
    expect(point(6000).luminaires[0]?.mountingHeightFt).toBe(19.7);
    expect(result.gridPoints).toEqual(point(6000).gridPoints);
    const kind = "exterior_luminaire_schedule";
    expect(evaluateFormSchedule(grounded, { kind, template: builtinFormTemplate(kind) }).grid.rows[0])
      .toEqual(expect.arrayContaining(["POLE", "19.7'"]));

    // The modeled base follows its pedestal. A point source is placed at the light itself.
    const pedestal = at(200);
    const raised = evaluateExteriorSitePhotometrics(pedestal);
    expect(raised.luminaires).toMatchObject([{ mountingKind: "pole", mountingHeightFt: 20.3 }]);
    expect(raised.gridPoints).toEqual(point(6200).gridPoints);
    expect(raised.gridPoints).not.toEqual(result.gridPoints);
    expect(evaluateFormSchedule(pedestal, { kind, template: builtinFormTemplate(kind) }).grid.rows[0])
      .toEqual(expect.arrayContaining(["POLE", "20.3'"]));
    for (const baseMm of [499, 500, 501, 6000]) {
      const body = evaluateExteriorSitePhotometrics(at(baseMm));
      expect(body.luminaires[0]?.mountingHeightFt).toBe(Math.round((baseMm + 6000) / FT * 10) / 10);
      expect(body.gridPoints).toEqual(point(baseMm + 6000).gridPoints);
    }
  });

  test("below-grade anchors do not move the light source to the base of a bollard", () => {
    const original = exteriorLightingModel(80, 30);
    const pole = original.elements["t-ext-pole"];
    if (pole?.kind !== "part_type") throw new Error("Missing test pole");
    const bare = runCmds(original, [
      { type: "delete_elements", ids: ["lp-1"], policy: "disconnect" },
      { type: "save_part_types", types: [{
        typeId: "bollard", definition: {
          ...pole.definition, familyName: "Lighted bollard", typeName: "42 inch",
          geometry: [
            { kind: "cylinder", axis: "z", center: [0, 0, 15], radius: 95, height: 30 },
            { kind: "cylinder", axis: "z", center: [0, 0, 548.4], radius: 100, height: 1036.8 },
            { kind: "cylinder", axis: "z", center: [45, 0, -88], radius: 6, height: 280 },
          ],
        },
      }] },
    ]);
    const model = runCmds(bare, [{ type: "place_part", partId: "light", typeId: "bollard",
      levelId: "L1", position: pt(80, 30), offsetMm: -25, mark: "BL-1",
      values: { "electrical.exterior_luminaire": true, "electrical.photometric_profile": "exterior_wall_pack_led" } }]);
    const result = evaluateExteriorSitePhotometrics(model);
    expect(result.luminaires).toMatchObject([{ mountingKind: "bollard", mountingHeightFt: 3.4 }]);
    expect(result.overallMaxFc).toBeGreaterThan(0);
  });

  test.each(["Sample product", "Wall sconce", "Wall pack"])("high wall fixtures on opposite faces and slab edges use their mounting side, never height alone (%s)", (familyName) => {
    const lamp = (partId: string, elementId: string, side: 1 | -1, faceOffsetMm: number): Command => ({
      type: "place_part", partId, typeId: "wall-product", mark: partId, levelId: "L1", offsetMm: 6000,
      position: pt(0, 0), host: { kind: "wall_face", elementId, stationMm: 3000, side, faceOffsetMm },
    });
    const model = runCmds(exteriorLightingModel(80, 30), [
      { type: "delete_elements", ids: ["lp-1"], policy: "disconnect" },
      { type: "save_part_types", types: [{ typeId: "wall-product", definition: {
        familyName, typeName: "A1", category: "lighting_fixture", hosting: "wall_face",
        typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
        geometry: [{ kind: "box", center: [0, 50, 0], size: [180, 100, 150] }],
        symbol: [{ kind: "circle", center: [0, 0], radius: 80 }], source: { kind: "builtin", libraryVersion: "test" },
      } }] },
      lamp("outside", "wall-s", -1, 0), lamp("inside", "wall-n", -1, 0),
      // The wall face offset puts these insertions exactly on opposite edges of the slab.
      lamp("outside-edge", "wall-s", -1, -125), lamp("inside-edge", "wall-n", -1, -125),
    ]);
    const result = evaluateExteriorSitePhotometrics(model);
    expect(result.luminaires).toMatchObject([{ mountingKind: "wall_pack", mountingHeightFt: 19.7, quantity: 2 }]);
    expect(result.luminaires[0]?.elementIds.slice().sort()).toEqual(["outside", "outside-edge"]);
    const calc = runPackCalc(ELEC_SET, { calc: "electrical.photometrics_site", inputs: {}, model });
    if (!calc.ok) throw new Error(calc.reason);
    expect(calc.run.values.find(v => v.key === "exterior_luminaires")?.value).toBe(2);
  });

  test("no site samples means NOT CHECKED in the calculation, schedule and plan", () => {
    const model = runCmds(exteriorLightingModel(80, 30), [
      { type: "delete_elements", ids: ["parcel-ext", "park-ext"], policy: "disconnect" },
      { type: "create_view", viewId: "v-site", name: "Site Lighting", viewType: "floor_plan",
        crop: { min: pt(-10, -10), max: pt(170, 130) },
        props: { level: "Level 1", scale: 120, discipline: "electrical", photometrics: { photometricsMode: "site" } } },
      { type: "create_sheet", sheetId: "sheet-site", number: "E-101", name: "Site" },
      { type: "place_viewport", viewportId: "vp-site", sheetId: "sheet-site", viewId: "v-site", center: { x: 400, y: 300 } },
    ]);
    const calc = runPackCalc(ELEC_SET, { calc: "electrical.photometrics_site", inputs: {}, model });
    if (!calc.ok) throw new Error(calc.reason);
    expect(calc.run.values.find((v) => v.key === "status")?.value).toBe("NOT CHECKED");
    expect(calc.run.steps.some((step) => step.detail.includes("PASS"))).toBe(false);
    expect(calc.run.issues.some((issue) => issue.severity === "error")).toBe(false);
    expect(evaluateExteriorSitePhotometrics(model)).toMatchObject({
      pass: false, passZones: false, passSpillLight: false, gridPoints: [], propertyLinePoints: [],
    });
    const kind = "exterior_photometrics_summary";
    const schedule = evaluateFormSchedule(model, { kind, template: builtinFormTemplate(kind) });
    expect(schedule.grid.rows.map((row) => row.at(-1))).toEqual(["NOT CHECKED", "NOT CHECKED"]);
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-site", { projectName: "Site Test" }));
    expect(svg).toContain("EXTERIOR SITE PHOTOMETRICS - NOT CHECKED");
  });

  test("a zone covered by a slab cannot pass, even with a sampled parcel and another passing zone", () => {
    const model = exteriorLightingModel(80, 30);
    const lit = { id: "lit", name: "Under pole", outline: [pt(75, 25), pt(85, 25), pt(85, 35), pt(75, 35)] };
    const covered = { id: "covered", name: "Inside", outline: [pt(55, 55), pt(65, 55), pt(65, 65), pt(55, 65)] };
    const options = { zonesOnly: true, maxPropertyLineFc: 10 };
    const control = evaluateExteriorSitePhotometrics(model, { ...options, zones: [lit] });
    expect(control.gridPoints).toHaveLength(1);
    expect(control.pass).toBe(true);
    const mixed = evaluateExteriorSitePhotometrics(model, { ...options, zones: [lit, covered] });
    expect(mixed.zones[1]).toMatchObject({ gridPoints: [], pass: false });
    expect(mixed.passSpillLight).toBe(true);
    expect(mixed.pass).toBe(false);
  });

  test("a missing or crossed outline cannot borrow a pass from the other zone or the modeled parcel", () => {
    const model = exteriorLightingModel(80, 30);
    const lit = { id: "lit", name: "Under pole", outline: [pt(75, 25), pt(85, 25), pt(85, 35), pt(75, 35)] };
    const options = { zonesOnly: true, maxPropertyLineFc: 10, zones: [lit] };
    expect(evaluateExteriorSitePhotometrics(model, options).status).toBe("pass");
    for (const outline of [[], [pt(75, 25), pt(85, 25)], [pt(75, 25), pt(85, 35), pt(75, 35), pt(85, 25)]]) {
      const result = evaluateExteriorSitePhotometrics(model, { ...options, zones: [lit, { id: "missing", name: "Other", outline }] });
      expect(result.status).toBe("not_checked");
      expect(result.zones[1]).toMatchObject({ zoneId: "missing", pass: false, gridPoints: [] });
      expect(evaluateExteriorSitePhotometrics(model, { ...options, propertyLine: outline })).toMatchObject({
        status: "not_checked", passZones: true, passSpillLight: false, propertyLinePoints: [],
      });
    }
    expect(evaluateExteriorSitePhotometrics(model, options).status).toBe("pass");
  });

  test("a perimeter check alone cannot certify a whole site or hide a measured violation", () => {
    const model = exteriorLightingModel(80, 2);
    // A cached full-site read must not supply zones that this request excludes.
    expect(evaluateExteriorSitePhotometrics(model).zones).toHaveLength(1);
    const failed = evaluateExteriorSitePhotometrics(model, { zonesOnly: true });
    expect(failed.zones).toHaveLength(0);
    expect(failed.spillViolations).toBeGreaterThan(0);
    expect(failed.status).toBe("fail");
    const partial = evaluateExteriorSitePhotometrics(model, { zonesOnly: true, maxPropertyLineFc: 10 });
    expect(partial).toMatchObject({ passSpillLight: true, passZones: false, pass: false, status: "not_checked" });
  });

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

  describe("the luminaire schedule's notes state the model's own results", () => {
    const kind = "exterior_luminaire_schedule";
    const notesOf = (model: ModelState, template = builtinFormTemplate(kind)) => evaluateFormSchedule(model, { kind, template }).notes;
    const UPLIGHT_NONE = "[1] Uplight: none above horizontal, by each fixture's assigned IES distribution and tilt.";

    test("spill light within the limit, over it, and never calculated", () => {
      const low = runCmds(exteriorLightingModel(80, 30), [
        { type: "set_element_values", elementIds: ["lp-1"], values: { "electrical.llf": 0.05 } },
      ]);
      const passed = evaluateExteriorSitePhotometrics(low);
      expect(passed.passSpillLight).toBe(true);
      expect(notesOf(low)).toEqual([
        UPLIGHT_NONE,
        `[2] Property-line spill light calculated at 56 points: highest ${passed.maxSpillFc.toFixed(2)} fc, within the 0.50 fc limit.`,
      ]);

      const over = exteriorLightingModel(80, 2);
      const failed = evaluateExteriorSitePhotometrics(over);
      expect(failed.spillViolations).toBeGreaterThan(0);
      expect(notesOf(over)[1]).toBe(
        `[2] Property-line spill light is over the 0.50 fc limit at ${failed.spillViolations} of 56 calculated points: highest ${failed.maxSpillFc.toFixed(2)} fc.`,
      );

      const noParcel = runCmds(over, [{ type: "delete_elements", ids: ["parcel-ext"], policy: "disconnect" }]);
      expect(notesOf(noParcel)[1]).toBe("[2] Property-line spill light not checked: draw the parcel boundary to calculate it.");
    });

    test("compares unrounded spill and shows why a near-limit point failed", () => {
      const near = runCmds(exteriorLightingModel(80, 30), [
        { type: "set_element_values", elementIds: ["lp-1"], values: { "electrical.llf": 0.4 } },
      ]);
      const result = evaluateExteriorSitePhotometrics(near);
      expect(result.maxSpillFc).toBeGreaterThan(0.5);
      expect(result.maxSpillFc).toBeLessThan(0.505);
      expect(result.passSpillLight).toBe(false);
      expect(result.propertyLinePoints.some((p) => p.fail && p.fc > 0.5)).toBe(true);
      expect(notesOf(near)[1]).toContain(`over the 0.50 fc limit`);
      expect(notesOf(near)[1]).toContain(`highest ${result.maxSpillFc.toFixed(3)} fc`);
      const summary = "exterior_photometrics_summary";
      const form = evaluateFormSchedule(near, { kind: summary, template: builtinFormTemplate(summary) });
      const row = form.grid.rows.find((r) => r[0]?.startsWith("Property-Line Spill"))!;
      expect(row).toEqual(expect.arrayContaining([result.maxSpillFc.toFixed(3), "FAIL"]));
      expect(evaluateExteriorSitePhotometrics(near, { maxPropertyLineFc: result.maxSpillFc }).passSpillLight).toBe(true);
    });

    test("an axial pole tilted half a degree sends light above horizontal below the first sampled angle", () => {
      const pole = exteriorLightingModel(80, 30, "site_area_pole_type5_led");
      expect(notesOf(pole)[0]).toBe(UPLIGHT_NONE);
      // A ray 0.25° above horizontal maps to 89.75° on this web.
      // Linear interpolation between 55 cd at 85° and 0 cd at 90° gives 2.75 cd.
      const tilted = runCmds(pole, [{ type: "set_element_values", elementIds: ["lp-1"], values: { "electrical.tilt_deg": 0.5 } }]);
      expect(notesOf(tilted)[0]).toBe("[1] Uplight: above horizontal from LP-1 as mounted.");
    });

    test("uplight comes from the assigned distribution and tilt, and a guessed one is not checked", () => {
      expect(notesOf(exteriorLightingModel(80, 30))[0]).toBe(UPLIGHT_NONE);
      // Tilted, a distribution that stops at horizontal throws some of its light up.
      const tilted = runCmds(exteriorLightingModel(80, 30), [{ type: "set_element_values", elementIds: ["lp-1"], values: { "electrical.tilt_deg": 30 } }]);
      expect(evaluateExteriorSitePhotometrics(tilted).uplight).toEqual({ status: "present", marks: ["LP-1"], uncheckedMarks: [] });
      expect(notesOf(tilted)[0]).toBe("[1] Uplight: above horizontal from LP-1 as mounted.");
      const guessed = runCmds(exteriorLightingModel(80, 30), [{ type: "set_element_values", elementIds: ["lp-1"], values: { "electrical.photometric_profile": "" } }]);
      expect(notesOf(guessed)[0]).toBe("[1] Uplight not checked: assign a Type C IES file to LP-1.");
      expect(notesOf(guessed)[1]).toMatch(/ Preview: IES file assumed for LP-1\.$/);
    });

    test("a schedule saved with the old fixed notes prints the results, and a person's own note stays", () => {
      const template = {
        ...builtinFormTemplate(kind),
        notes: [
          { mark: "1", text: "Full-cutoff Dark-Sky exterior LED luminaires (0% uplight above 90°, IES LM-63 Type C)." },
          { mark: "2", text: "Property-line spill light verified <= 0.50 fc per IES/IDA MLO LZ-2/LZ-3." },
          { mark: "3", text: "Finish to match the bollards." },
        ],
      };
      const over = exteriorLightingModel(80, 2);
      expect(notesOf(over, template)).toEqual([...notesOf(over), "[3] Finish to match the bollards."]);
    });

    test("keeps custom note text that matches an inherited property", () => {
      const notes = ["constructor", "toString", "__proto__"].map((text, i) => ({ mark: String(i + 1), text }));
      const template = { ...builtinFormTemplate(kind), notes };
      expect(notesOf(exteriorLightingModel(80, 30), template)).toEqual(["[1] constructor", "[2] toString", "[3] __proto__"]);
    });

    test("the summary prints the lowest spill it calculated", () => {
      const model = exteriorLightingModel(80, 30);
      const outline = [pt(70, 20), pt(90, 20), pt(90, 35), pt(70, 35)];
      const tight = runCmds(model, [
        { type: "delete_elements", ids: ["parcel-ext"], policy: "disconnect" },
        { type: "create_zone", zoneId: "parcel-small", name: "Small parcel", purpose: "civil.parcel", outline: { levelId: "L1", outline } },
      ]);
      const summary = "exterior_photometrics_summary";
      const form = evaluateFormSchedule(tight, { kind: summary, template: builtinFormTemplate(summary) });
      const row = form.grid.rows.find((r) => r[0]?.startsWith("Property-Line Spill"))!;
      const lowest = Math.min(...evaluateExteriorSitePhotometrics(tight).propertyLinePoints.map((p) => p.fc));
      expect(lowest).toBeGreaterThan(0);
      expect(row[form.grid.headings.indexOf("CALC MIN (FC)")]).toBe(lowest.toFixed(2));
    });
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
    expect(after.grid.headings).toEqual(expect.arrayContaining(["HEIGHT (m)", "MH (m)", "TYPE (FT)"]));
    expect(after.grid.rows[0]?.[0]).toBe("6.10 m");
    expect(after.grid.rows[0]?.[after.grid.headings.indexOf("MH (m)")]).toBe("6.10 m");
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
