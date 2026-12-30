/**
 * @jest-environment node
 *
 * Sheet A-501: the model's own materials and envelope assemblies. The
 * finishes and layered types are project records saved in the Showcase (no
 * add-on), a sample pavilion uses them, and the sheet prints each
 * assembly's R and U worked out from the records.
 */
import { drawingCaps } from "@permitzip/bim-kernel";
import {
  assemblyThermalSummary,
  buildSheetSceneFor,
  commandSchema,
  executeCommand,
  extractModelAnalyticalBoundaries,
  layerSetOf,
  projectLayerSets,
  projectMaterialRecordId,
  projectMaterials,
  resolveElementSurfaceMaterial,
  sceneToSvg,
  sheetProof,
  storedViewportOverhangs,
} from "@permitzip/bim-kernel";
import { layerThicknessRule } from "@permitzip/bim-pack-architecture";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { PROJECT_MATERIALS_SHOWCASE_SHEET, showcaseProjectMaterialsSheet } from "../src/seed/showcase-project-materials";

describe("Showcase A-501: project materials and envelope assemblies", () => {
  const model = createShowcaseDemoModel();
  const sheetId = PROJECT_MATERIALS_SHOWCASE_SHEET;

  it("saves the materials and layer sets as project records the kernel resolves", () => {
    const materials = projectMaterials(model).map((m) => m.id);
    expect(materials).toEqual(expect.arrayContaining(["project.white_stucco", "project.shellstone_veneer", "project.cypress_siding", "project.cement_tile", "project.pool_plaster", "project.xps_ci", "project.cool_roof_membrane"]));
    const a501 = ["project.cement_tile_terrace", "project.cool_roof_polyiso", "project.cypress_cmu_ci", "project.shellstone_cmu_ci", "project.stucco_cmu_ci"];
    const a1183 = ["project.a1183_dry", "project.a1183_floor", "project.a1183_wet"];
    // G-917's two came in from a synthetic IFC file, with no thermal data (an IFC layer set gives none). G-965 gives two roof decks theirs.
    const sets = projectLayerSets(model).map((s) => s.id).sort();
    expect(sets).toEqual([...a501, ...a1183, "project.a207_wall", "project.g461_partition", "project.brick_cavity_wall_300", "project.concrete_floor_with_screed", "project.g965_metal_deck_roof", "project.g965_roof_deck"].sort());
    for (const set of projectLayerSets(model).filter((s) => a501.includes(s.id))) expect(assemblyThermalSummary(set, { elements: model.elements }).missingThermalMaterials).toEqual([]);
  });

  it("shows the G-461 partition in the walk's units after a model unit switch", () => {
    const wall = model.elements["g461-wall-framed"];
    if (!wall) throw new Error("Missing framed partition");
    expect(layerSetOf(model.elements, wall)?.layers.map((l) => l.thicknessMm)).toEqual([15.875, 139.7, 15.875]);
    const sheet = "sheet-g461-inside";
    const print = (m: typeof model) => sceneToSvg(buildSheetSceneFor(m, sheet, { projectName: "Showcase" }));
    const imperial = print(model);
    expect(imperial).toContain("4 ft");
    expect(imperial).toContain("5/8&quot;");
    expect(imperial).toContain("5 1/2&quot;");
    const switched = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!switched.ok) throw new Error(switched.error.message);
    const metric = print(switched.model);
    for (const measurement of ["1219 mm", "16 mm", "140 mm"]) expect(metric).toContain(drawingCaps(measurement));
    expect(sheetProof(switched.model, sheet).findings).toEqual([]);
  });

  it("renders each pavilion element with the outer layer of its assembly", () => {
    const surface = (id: string) => resolveElementSurfaceMaterial(model, model.elements[id]!)?.id;
    expect(layerSetOf(model.elements, model.elements["a501-wall-s"]!)?.id).toBe("project.stucco_cmu_ci");
    expect(surface("a501-wall-s")).toBe("project.white_stucco");
    expect(surface("a501-wall-e")).toBe("project.shellstone_veneer");
    expect(surface("a501-wall-w")).toBe("project.cypress_siding");
    expect(surface("a501-roof")).toBe("project.cool_roof_membrane");
    expect(surface("a501-terrace")).toBe("project.cement_tile");
    expect(surface("a501-pool")).toBe("project.pool_plaster");
  });

  it("keeps the pavilion out of the building's energy model", () => {
    const boundaries = extractModelAnalyticalBoundaries(model);
    const sources = JSON.stringify(boundaries);
    expect(sources).not.toContain("a501-");
  });

  it("withholds ratings on the printed note if a layer is missing", () => {
    const elements = { ...model.elements };
    delete elements[projectMaterialRecordId("project.xps_ci")];
    const note = showcaseProjectMaterialsSheet({ ...model, elements }).find((c) => c.type === "create_text_note");
    if (note?.type !== "create_text_note") throw new Error("missing A-501 note");
    const line = note.paragraphs.find((p) => p.runs[0]?.text.includes("(project.stucco_cmu_ci)"))?.runs[0]?.text;
    expect(line).toContain("R and U unknown (missing conductivity: project.xps_ci)");
    expect(line).not.toContain("insulation R-");
  });

  it("prints the note and the realistic 3D view on A-501, inside the drawing area, with R and U from the records", () => {
    expect(model.elements[sheetId]).toMatchObject({ kind: "sheet", number: "A-501" });
    const viewports = Object.values(model.elements).filter((e) => e.kind === "viewport" && e.sheetId === sheetId).map((e) => e.id);
    expect(viewports.sort()).toEqual(["vp-a501-project-materials-3d", "vp-a501-project-materials-plan"]);
    expect(storedViewportOverhangs(model, viewports)).toEqual([]);
    expect(sheetProof(model, sheetId).findings).toEqual([]);
    expect(model.elements["view-a501-project-materials-3d"]).toMatchObject({ kind: "view", viewType: "three_d", props: { projection: "perspective", visualStyle: "realistic" } });
    const wall = projectLayerSets(model).find((s) => s.id === "project.stucco_cmu_ci")!;
    const t = assemblyThermalSummary(wall, { elements: model.elements });
    expect(t.rImperial).toBeCloseTo(10.5, 1);
    if (t.rImperial === null || t.uValueImperial === null) throw new Error("incomplete Showcase wall");
    const note = model.elements["note-a501-project-materials"] as unknown as { note: { paragraphs: { runs: { text: string }[] }[] } };
    const lines = note.note.paragraphs.map((p) => p.runs.map((r) => r.text).join(""));
    expect(lines).toContain(`White stucco, 38.1 mm XPS ci, 194 mm CMU (project.stucco_cmu_ci): R-${t.rImperial.toFixed(1)} overall, U-${t.uValueImperial.toFixed(3)}, insulation R-7.5, surface SR 0.78 / TE 0.90, 271 mm.`);
    expect(lines.some((l) => l.includes("no code value is built in"))).toBe(true);
    const svg = sceneToSvg(buildSheetSceneFor(model, sheetId, { projectName: "Showcase" }));
    expect(svg).toContain('data-note-id="note-a501-project-materials"');
    expect(svg).toContain(">A-501</text>");
  });

  it("prints which layers miss their element's thickness, as the check flags them", () => {
    const engine = new LintEngine([layerThicknessRule]);
    engine.build(model);
    const found = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } });
    const flagged = new Set(found.flatMap((f) => f.elementIds));
    expect(["slab-l1-main", "w-l1-wet", "roof-west-shed"].filter((id) => flagged.has(id))).toHaveLength(3);
    expect([...flagged].filter((id) => id.startsWith("a501-"))).toEqual([]);
    const note = model.elements["note-a501-layer-thickness"] as unknown as { note: { paragraphs: { runs: { text: string }[] }[] } };
    const lines = note.note.paragraphs.map((p) => p.runs.map((r) => r.text).join(""));
    expect(lines).toEqual(expect.arrayContaining([
      expect.stringContaining("Pavilion: 6 of 6 layered elements add up"),
      "Level 1 slab: layers 216 mm, body 203 mm, 13 mm too much.",
      "Level 1 wet wall: layers 124 mm, body 203 mm, 79 mm too little.",
      "West shed roof: layers 361 mm, body 254 mm, 107 mm too much.",
    ]));
  });

  it("prints each layer's measured quantity, and names the pool as not measured", () => {
    const note = model.elements["note-a501-layer-quantities"] as unknown as { note: { paragraphs: { runs: { text: string }[] }[] } };
    const lines = note.note.paragraphs.map((p) => p.runs.map((r) => r.text).join(""));
    // Two 9 m and two 6 m walls, 12 ft high: 30 × 3.6576 = 109.728 m².
    expect(lines).toContain("Walls: Concrete Masonry (CMU), 194 mm, 109.7 m², 21.29 m³");
    // The terrace is 8 × 9 m with no openings.
    expect(lines).toContain("Terrace: Mortar setting bed, 25 mm, 72.0 m², 1.80 m³");
    expect(lines[lines.length - 1]).toContain("because no layers are named: reflecting pool. Layers that miss their element's thickness: none.");
  });
});
