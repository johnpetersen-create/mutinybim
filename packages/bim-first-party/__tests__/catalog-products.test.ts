/** @jest-environment node */
import { STRUCTURAL_VISUAL_PIECES, structuralPartTypeId } from "@permitzip/bim-pack-structural";
import { AVATAR_PART_TYPE_ID, OPEN_SHELF_CABINET_TYPE_ID } from "@permitzip/bim-pack-architecture";
import {
  DEFAULT_SETTINGS, PARTS_CONNECTOR_VALUES_FEATURE, SERVICES_REGISTRY_FEATURE, builtinPartType, builtinPartTypes, executeCommand, materialOf,
  partTypeDefinitionSchema, partTypeImportReport, partTypeIssues, resolveConnectors,
  resolveGeometry, serviceById, validateModel, withUpgradePolicy, type ModelState,
} from "@permitzip/bim-kernel";
import { LANDSCAPE_PART_TYPE_ID } from "@permitzip/bim-pack-civil";

const entries = builtinPartTypes();
const products = entries.filter(e => e.definition.typeValues.reference_type);

test("manufacturer options retain the original library type and use distinct, traceable IDs", () => {
  const ids = new Set(entries.map(e => e.id));
  expect(ids.size).toBe(entries.length);
  expect(products.length).toBeGreaterThanOrEqual(109);
  for (const { id, definition: d } of products) {
    const v = d.typeValues;
    expect(v.reference_type).not.toEqual(id);
    expect(ids.has(String(v.reference_type))).toBe(true);
    expect(v.cut_sheet).toMatch(/^https:\/\//);
    expect(v.reference_notes).toBeTruthy();
    expect(materialOf(String(v.material_id))).toBeTruthy();
  }
});

test.each(["equipment-connection-1p", "equipment-connection-2p", "equipment-connection-3p",
  "meter-stack-4gang-208", "meter-stack-6gang-208", "transformer-45kva", "transformer-75kva",
  "transformer-112_5kva", "ats-400-480", "generator-150kw-480"])("%s offers the current pair and preserves the original product and starter", slug => {
  const base = "builtin:" + slug;
  const current = products.find(row => row.definition.typeValues.reference_type === base + "@2")!;
  expect(current.id).toMatch(/@2$/);
  const previous = builtinPartType(current.id.replace(/@2$/, "@1"))!;
  expect(previous.definition.typeValues.reference_type).toBe(base + "@1");
  expect(previous.definition.geometry).toEqual(current.definition.geometry);
  expect(previous.definition.connectors).toEqual(current.definition.connectors);
  expect(builtinPartType(base + "@1")).toBeDefined();
  expect(entries.some(row => row.id === previous.id || row.id === base + "@1")).toBe(false);
});

test.each(products)("resolves and places $id with its registered services", ({ id, definition }) => {
  const { typeValues: v } = definition;
  const driver = String(v.size_parameter ?? "");
  const sizes = driver ? String(v.size_options_mm).split(",").map(Number) : [0];
  const schedule = v.connection_types_by_size ? String(v.connection_types_by_size).split(",") : [];
  if (schedule.length) expect(schedule).toHaveLength(sizes.length);
  for (const [i, size] of sizes.entries()) {
    const d = driver ? { ...definition, typeValues: {
      ...v, [driver]: size, ...(schedule[i] ? { default_connection_type: schedule[i]! } : {}),
    } } : definition;
    partTypeDefinitionSchema.parse(d);
    expect(partTypeIssues(d)).toEqual([]);
    expect(partTypeImportReport(d).problems).toEqual([]);
    const solids = resolveGeometry(d);
    expect(solids.length).toBeGreaterThan(1);
    for (const solid of solids) expect(solid.material && materialOf(solid.material)).toBeTruthy();
    const ports = resolveConnectors(d);
    expect(ports.length).toBeGreaterThan(0);
    for (const [index, port] of ports.entries()) {
      expect(serviceById(port.systemKind)?.connector).toBe(port.domain);
      expect(["in", "out", "bidirectional"]).toContain(port.flowDirection);
      expect(port.flowDirection).toBe(d.connectors[index]?.flowDirection);
    }
    const model: ModelState = { modelId: "catalog", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const level = executeCommand(model, { type: "create_level", levelId: "l1", name: "Ground", elevationMm: 0 });
    if (!level.ok) throw new Error(level.error.message);
    const result = withUpgradePolicy(f => f === SERVICES_REGISTRY_FEATURE || (f === PARTS_CONNECTOR_VALUES_FEATURE && d.connectors.some(c => c.values !== undefined)), () => executeCommand(level.model, {
      type: "place_part", levelId: "l1", typeId: id, partId: "item", partType: d, position: { x: 0, y: 0 }, offsetMm: 0,
    }));
    if (!result.ok) throw new Error(result.error.message);
    expect(validateModel(result.model)).toEqual([]);
  }
});

test.each(["nf-30", "nf-60", "fused-60", "fused-100"])("disconnect %s product ports follow the selected system", slug => {
  for (const voltage of [208, 480]) {
    const options = products.filter(row => row.definition.typeValues.reference_type === `builtin:disconnect-${slug}-${voltage}@1`);
    expect(options.length).toBeGreaterThan(0);
    for (const { definition } of options) {
      expect(resolveConnectors(definition).map(port => [port.id, port.voltage])).toEqual([["line", voltage], ["load", voltage]]);
      if (voltage === 208) expect(definition.typeValues.motor_hp_at_480v_three_phase).toBeUndefined();
    }
  }
});

test.each([
  ["nf-30", "HU361RB", 30, undefined, 20],
  ["nf-60", "HU362", 60, undefined, 50],
  ["fused-60", "H362", 60, 40, 30],
  ["fused-100", "H363RB", 100, 80, 60],
] as const)("Square D %s matches the project voltage at both ports", (slug, model, amps, fuseA, hp480) => {
  for (const voltage of [208, 480]) {
    const ref = `builtin:disconnect-${slug}-${voltage}@1`;
    const d = products.find(row => row.definition.typeValues.reference_type === ref && row.definition.typeValues.model_number === model)?.definition;
    if (!d) throw new Error(`Missing ${model} option for ${ref}`);
    expect(d.typeValues).toMatchObject({ manufacturer: "Square D", voltage, phases: "3", bus_rating: amps });
    expect(d.typeValues.fuse_rating).toBe(fuseA);
    expect(d.typeValues.motor_hp_at_480v_three_phase).toBe(voltage === 480 ? hp480 : undefined);
    expect(d.typeValues.reference_notes).toContain(`600 V maximum, ${voltage} V project use`);
    expect(resolveConnectors(d)).toMatchObject([
      { id: "line", voltage, poles: 3, flowDirection: "in" },
      { id: "load", voltage, poles: 3, flowDirection: "out" },
    ]);
  }
});

test("the 480Y/277 V starter has a matching three-phase diesel option and distinct alternatives", () => {
  const options = products.filter(row => row.definition.typeValues.reference_type === "builtin:generator-150kw-480@2");
  const gen = options.find(row => row.definition.typeValues.model_number === "C150D6D B943-2 · 480 V diesel")!.definition;
  expect(options.map(row => row.definition.typeValues)).toEqual(expect.arrayContaining([
    expect.objectContaining({ voltage: 240, phases: "1", fuel: "Diesel" }),
    expect.objectContaining({ voltage: 480, phases: "3", fuel: "Natural gas" }),
  ]));
  expect(gen.typeValues).toMatchObject({
    kw: 150, kva: 187.5, voltage: 480, phases: "3", fuel: "Diesel",
    width: 2868, depth: 1016, height: 1405, wet_mass_kg: 1390,
    standby_us_gph: 11.7, max_fuel_flow_us_gph: 27,
  });
  // A060C858 measures stub-ups from the left skid end, the exhaust from the right.
  for (const [fuel, breaker] of [[1357, 261], [1403, 658], [1449, 1055]] as const) {
    const d = { ...gen, typeValues: { ...gen.typeValues, fuel_entry_mm: fuel, breaker_entry_mm: breaker } };
    expect(partTypeImportReport(d).problems).toEqual([]);
    const ports = Object.fromEntries(resolveConnectors(d).map(p => [p.id, p]));
    expect(ports.output).toMatchObject({ voltage: 480, poles: 3, flowDirection: "out", position: [breaker - 1434, -390, 0] });
    expect(ports.heater).toMatchObject({ voltage: 120, flowDirection: "in" });
    expect(ports.diesel).toMatchObject({ diameter: 6.35, flowDirection: "in", position: [fuel - 1474, 218, 0] });
    expect(ports.return).toMatchObject({ diameter: 6.35, flowDirection: "out", position: [fuel - 1394, 218, 0] });
    expect(ports.exhaust).toMatchObject({ diameter: 76.2, endType: "mechanical.threaded_flue", flow: 1258, position: [639, 218, 1275] });
    expect(ports.intake).toMatchObject({ flowDirection: "in", flow: 522 });
    expect(ports.radiator).toMatchObject({ flowDirection: "out", flow: 10800 });
  }
});

/**
 * Generic small air terminals (small diffusers, sidewall registers, return
 * filter grilles, wall caps and intake hoods), the shower tray and the
 * condensate pump have no sourced option yet, nor do the generic sprinkler heads. Each product needs a
 * manufacturer's cut sheet. Remove an id when its product lands.
 */
const AWAITING_PRODUCT = new Set([
  "builtin:supply-diffuser-10@1",
  "builtin:supply-diffuser-12@1",
  "builtin:sidewall-register-10x6@1",
  "builtin:sidewall-register-14x6@1",
  "builtin:return-filter-grille-14@1",
  "builtin:return-filter-grille-16@1",
  "builtin:return-filter-grille-20@1",
  "builtin:wall-cap-4@1",
  "builtin:wall-cap-6@1",
  "builtin:dryer-wall-cap-4@1",
  "builtin:intake-hood-6@1",
  "builtin:intake-hood-8@1",
  "builtin:plumbing-shower@1",
  "builtin:panelboard-250-400-mcb@1",
  "builtin:plumbing-condensate-pump@1",
  "builtin:fp-sprinkler-pendent@1",
  "builtin:fp-sprinkler-upright@1",
  "builtin:fp-sprinkler-sidewall@1",
]);

/**
 * The Civil landscape library is not bought off a cut sheet: a plant is
 * specified by its species (its botanical name), and the site furnishings,
 * scale figures and accent lights are generic visual parts with no
 * connectors. None takes a manufacturer product option.
 */
const LANDSCAPE = new Set<string>(Object.values(LANDSCAPE_PART_TYPE_ID));
/** What people wear while walking: like the scale figures, nobody buys one off a cut sheet. */
const AVATARS = new Set<string>(Object.values(AVATAR_PART_TYPE_ID));

/** Generic structural pieces: sawn wood is bought by size and grade, and none of these stands for a maker's product. */
const STRUCTURAL = new Set<string>(STRUCTURAL_VISUAL_PIECES.map((piece) => structuralPartTypeId(piece.slug)));
/** Parametric custom joinery built from sheet stock to instance dimensions: no manufacturer cut sheet or connectors. */
const MILLWORK = new Set<string>([OPEN_SHELF_CABINET_TYPE_ID]);

/**
 * Hangers, conduit boxes and parapet scuppers are bought by size from any maker, or made to the drawing. Each type is a
 * named size and carries no maker, model or rating, so nothing in it stands for one.
 */
const BY_SIZE = new Set(entries.map((row) => row.id).filter((id) => /^builtin:(hanger-|conduit-(junction|pull)-box-|roof-scupper-overflow@|overflow-downspout-nozzle@|plumbing-drain-outfall@)/.test(id)));

test("every starter has a documented product choice and explicit connector flow", () => {
  const covered = new Set(products.map(row => row.definition.typeValues.reference_type));
  const starters = entries.filter(row => !row.definition.typeValues.reference_type);
  expect(starters.filter(row => !covered.has(row.id) && !AWAITING_PRODUCT.has(row.id) && !LANDSCAPE.has(row.id) && !AVATARS.has(row.id) && !STRUCTURAL.has(row.id) && !MILLWORK.has(row.id) && !BY_SIZE.has(row.id)).map(row => row.id)).toEqual([]);
  expect(BY_SIZE.size).toBe(21);
  expect(starters.filter(row => BY_SIZE.has(row.id)).flatMap(row => Object.keys(row.definition.typeValues).filter(key => /manufacturer|model|rating|capacity|load/.test(key)))).toEqual([]);
  expect(starters.filter(row => STRUCTURAL.has(row.id) && !covered.has(row.id) && row.definition.connectors.length === 0)).toHaveLength(STRUCTURAL.size);
  expect(starters.filter(row => MILLWORK.has(row.id) && !covered.has(row.id) && row.definition.connectors.length === 0)).toHaveLength(MILLWORK.size);
  expect(starters.filter(row => AVATARS.has(row.id)).map(row => row.definition.connectors.length)).toEqual([0, 0, 0]);
  // A landscape type has no product option and no connector; each plant names its species.
  const landscape = starters.filter(row => LANDSCAPE.has(row.id));
  expect(landscape).toHaveLength(LANDSCAPE.size);
  expect(landscape.filter(row => covered.has(row.id) || row.definition.connectors.length > 0).map(row => row.id)).toEqual([]);
  expect(landscape.filter(row => row.definition.typeValues.plant_category && !row.definition.typeValues.botanical_name).map(row => row.id)).toEqual([]);
  // The waiting list only shrinks: each id is still a starter and still has no product.
  expect([...AWAITING_PRODUCT].filter(id => covered.has(id) || !starters.some(row => row.id === id))).toEqual([]);
  expect(starters.flatMap(row => resolveConnectors(row.definition)
    .filter(port => !port.flowDirection).map(port => row.id + "/" + port.id))).toEqual([]);
});

test("fire alarm options retain starter roles and only advertise their wired circuit types", () => {
  for (const [model, role, circuits, ports] of [
    ["AFC-50", "panel", undefined, ["slc", "nac1", "nac2"]],
    ["PAD300-PD", "smoke_detector", "SLC", ["in"]],
    ["PAD100-CD", "co_detector", "SLC", ["in"]],
    ["PAD100-PSDA", "pull_station", "SLC", ["in"]],
    ["PE-HSR", "horn_strobe", "NAC", ["in"]],
  ] as const) {
    const d = products.find(row => row.definition.typeValues.model_number === model)!.definition;
    const base = entries.find(row => row.id === d.typeValues.reference_type)!.definition;
    expect(d.typeValues.fire_alarm_role).toBe(role);
    expect(base.typeValues.fire_alarm_role).toBe(role);
    expect(base.typeValues.manufacturer).toBeUndefined();
    expect(d.typeValues.fire_alarm_circuit_types).toBe(circuits);
    expect(resolveConnectors(d).map(c => [c.systemKind, c.id])).toEqual(ports.map(id => ["fire_alarm", id]));
  }
});
