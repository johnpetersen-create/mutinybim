/**
 * The reference finds what agents looked for and missed in the MutinyBench
 * traces (#256, failure mode F5): an option by its name ("cap" → capEnd on
 * routes.along and route_run), a command by a guessed name (`rotate_part`,
 * `update_part`, `set_part_mark`, `cap_run_end`), the model's element reads
 * (ofKind, not ctx.model.elements), and that IFC import is an app step
 * while a script can export IFC. Each case fails on the reference before this change.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { KIT_ENTRIES, KIT_RECIPES, nearCommandNames, nearTopicNames, referenceTopic, searchReference, type ReferenceHit } from "../src/reference";

const names = (hits: readonly ReferenceHit[]) => hits.map((h) => h.name);
const CAP_RECIPE = "Cap an open duct or pipe end";
const summaryOf = (hit: ReferenceHit | undefined) => (hit && "summary" in hit ? hit.summary : "");
const optionsOf =(hits: readonly ReferenceHit[], name: string) => {
  const hit = hits.find((h) => h.name === name);
  return hit && "options" in hit ? hit.options : undefined;
};

describe("reference-finds-options", () => {
  beforeAll(() => installFirstPartyAddOns());

  it.each([
    ["documents.plan", "create a floor plan", "documents.planView"],
    ["documents.viewport", "place a view on a sheet", "documents.place"],
  ])("resolves %s to the callable function and its example", (guess, request, target) => {
    const topic = referenceTopic(guess);
    expect(topic).toMatchObject({ kind: "function", name: target });
    expect(topic?.example).toContain(`${target}(ctx,`);
    expect(topic?.example).toContain("ctx.note({ publicNote:");
    expect(names(searchReference(guess, 3))).toContain(target);
    expect(names(searchReference(request, 3))).toContain(target);
  });

  it("keeps viewport edits separate from placing a view", () => {
    expect(referenceTopic("documents.moveViewport")?.name).toBe("documents.moveViewport");
    expect(referenceTopic("documents.viewportUnknown")).toBeNull();
  });

  it.each(["ceiling space", "ceiling space id", "link ceiling to room", "ceiling room outline"])("explains the optional ceiling link for %s", (query) => {
    const [first] = searchReference(query, 3);
    expect(first?.name).toBe("building.ceiling");
    expect(summaryOf(first)).toContain("space on the same level");
    expect(summaryOf(first)).toContain("room outline");
    expect(summaryOf(first)).toContain("building.planArea(ctx, roomId).outline.map");
    expect(summaryOf(first)).toContain("x: units.mm(x), y: units.mm(y)");
  });

  it("still finds the return plenum for a ceiling air path", () => {
    expect(searchReference("ceiling space return air", 3)[0]?.name).toBe("thermal.returnPlenum");
  });

  it.each(["Check linked files before copying", "Check conflicting aliases"])("finds source intake for %s", (query) => {
    expect(names(searchReference(query, 3))).toContain("documents.reviewSourceIntake");
  });

  it.each(["see yourself", "rear camera", "follow camera", "third person"])("finds the walk that starts from behind by %s", (query) => {
    const preset = searchReference(query, 3).find((hit) => hit.name === "rendering.walkthroughPreset");
    expect(summaryOf(preset)).toContain("walkProfile.startBehind");
  });

  it.each(["work clothes", "default avatar", "what people look like"])("finds the walk's crew by %s", (query) => {
    const preset = searchReference(query, 3).find((hit) => hit.name === "rendering.walkthroughPreset");
    expect(summaryOf(preset)).toContain("people.construction-man");
  });

  it.each(["E-204", "HP-1", "hospital lighting"])("finds the Showcase demand comparison from %s", (query) => {
    const read = searchReference(query, 3).find((hit) => hit.name === "ctx.read");
    expect(summaryOf(read)).toContain('ctx.read("electrical.loads", { panel: "HP-1", nec_edition: "2023" })');
    expect(summaryOf(read)).toContain('occupancy: "hospital"');
  });

  it.each(["manufacturer ratings", "design comparison", "catalog evidence", "sample pressure"])(
    "finds the component comparison by %s",
    (query) => {
      expect(names(searchReference(query, 3))).toContain("documents.reviewComponentRatings");
    },
  );
  it.each([
    ["edit feeder type", "feeder-schedule"],
    ["feet and inches", "units.parse"],
    ["grouped numbers", "grouped-lengths"],
    ["window schedule", "documents.scheduleRows"],
  ])('"%s" finds %s in the first three results', (query, target) => {
    expect(names(searchReference(query, 3))).toContain(target);
  });

  it.each(["G-981", "Central European letters", "accented letters", "Czech room names", "Latin Extended-A", "letters on a sheet", "Czech sheet note"])('"%s" finds the letters example first', (query) => {
    expect(names(searchReference(query, 3))[0]).toBe("central-european-letters");
  });

  it.each(["change equipment type", "swap a disconnect", "switch part type", "replace equipment", "retype a part", "values left out", "change part family"])('"%s" finds equipment.changeType first', (query) => {
    expect(names(searchReference(query, 3))[0]).toBe("equipment.changeType");
  });

  it.each(["calculate drain size", "plumbing edition", "code edition", "NEC edition", "fuel gas edition"])('"%s" finds ctx.calc in the first three results', (query) => {
    expect(names(searchReference(query, 3))).toContain("ctx.calc");
  });

  it.each([
    ["size a drain", "plumbing.sizeSystem"],
    ["fixture units", "plumbing.sizeSystem"],
    ["unconnected fixtures", "checks.openEnds"],
    ["draw a pipe", "routes.along"],
    ["vertical connector", "routes.along"],
    ["run height", "routes.along"],
    ["vent riser", "aav-trap-arm"],
    ["pipe size", "routes.pipe"],
    ["copper clearance", "routes.reviewPipeBody"],
    ["plastic clearance", "routes.reviewPipeBody"],
    ["PVC clearance", "routes.reviewPipeBody"],
  ])('"%s" finds %s in the first three results', (query, target) => {
    expect(names(searchReference(query, 3))).toContain(target);
  });

  it('"cap" finds routes.capEnd and the capEnd option on routes.along and route_run, and says which option matched', () => {
    const hits = searchReference("cap");
    // The cap recipe leads; routes.capEnd (cap an end already in the model, #1345) is in the next three.
    expect(names(hits)[0]).toBe(CAP_RECIPE);
    expect(names(hits).slice(1, 4)).toContain("routes.capEnd");
    expect(optionsOf(hits, "routes.along")).toContain("capEnd");
    expect(optionsOf(hits, "routes.trimExtend")).toContain("cap");
    // The raw command is under "capEnd" (the kit functions fill "cap"'s first results).
    const exact = searchReference("capEnd");
    expect(optionsOf(exact, "route_run")).toEqual(["capEnd"]);
    expect(summaryOf(exact.find((h) => h.name === "route_run"))).toContain("takes capEnd");
  });

  it("finds a new run by a plain end cap search and keeps guidance for graded drops", () => {
    const hits = searchReference("end cap");
    const first = hits.find((hit) => hit.kind === "function");
    expect(first?.name).toBe("routes.along");
    expect(optionsOf(hits, "routes.along")).toContain("capEnd");
    expect(summaryOf(first)).toMatch(/capEnd: true.*end cap/);
    expect(summaryOf(first)).toContain("condensate-short-drop");
    expect(summaryOf(first)).toContain("preserve grade");
    expect(names(searchReference("capEnd")).filter((name) => name !== CAP_RECIPE)[0]).toBe("routes.capEnd");
  });

  it('"end cap" puts routes.along first after the cap recipe; "capEnd" puts routes.capEnd first, then routes.along', () => {
    expect(names(searchReference("end cap")).filter((n) => n !== CAP_RECIPE)[0]).toBe("routes.along");
    expect(names(searchReference("capEnd")).filter((n) => n !== CAP_RECIPE).slice(0, 2)).toEqual(["routes.capEnd", "routes.along"]);
  });

  it('"mark" finds set_parameters, the command whose mark field sets a part\'s mark', () => {
    const hits = searchReference("mark");
    expect(names(hits)).toContain("set_parameters");
    expect(optionsOf(hits, "set_parameters")).toEqual(["mark"]);
  });

  it.each([
    ["rotate_part", "rotate_elements"],
    ["set_part_mark", "set_parameters"],
    ["cap_run_end", "route_run"],
    ["rotate_element", "rotate_elements"],
  ])("a guessed command %s suggests %s first", (guess, meant) => {
    expect(nearCommandNames(guess)[0]).toBe(meant);
  });

  it("update_part suggests the commands that set a part's values", () => {
    expect(nearCommandNames("update_part").slice(0, 3)).toEqual(expect.arrayContaining(["set_parameters", "set_element_values"]));
  });

  it("a misspelt topic suggests the real one", () => {
    expect(nearTopicNames("routes.alongg")[0]).toBe("routes.along");
    expect(nearTopicNames("ctx.models")[0]).toBe("ctx.model");
  });

  it("ctx.model leads with ofKind and find, with an example that uses them, and says there is no ctx.model.elements", () => {
    const hits = searchReference("model elements");
    expect(names(hits)[0]).toBe("ctx.model");
    const model = KIT_ENTRIES.find((e) => e.name === "ctx.model");
    const summary = model?.summary ?? "";
    expect(summary.indexOf("ofKind")).toBeGreaterThan(-1);
    expect(summary.indexOf("ofKind")).toBeLessThan(summary.indexOf("levels()"));
    expect(summary).toContain("There is no `ctx.model.elements`");
    expect(model?.example).toContain('ctx.model.ofKind("part")');
    expect(model?.example).toContain(".find(");
  });

  it.each(["DWG sheet", "DWG with images", "DXF with PDF", "CAD ZIP"])('"%s" finds the sheet exporter in the first three results', (query) => {
    expect(names(searchReference(query, 3))).toContain("documents.exportModel");
  });

  it.each(["export a GLB", "export equipment by mark", "export object by mark"])("finds the 3D writer for %s", (query) => {
    expect(names(searchReference(query, 3))).toContain("documents.exportModel");
  });

  it.each(["drawing zip", "package a drawing", "send a DXF", "CAD attachments", "sheet with pictures"])('"%s" finds a CAD export in the first three results', (query) => {
    expect(names(searchReference(query, 3))).toContain("documents.exportModel");
  });

  it.each(["P-501", "G-075"])("finds the export example by its Showcase sheet %s", (sheet) => {
    expect(names(searchReference(sheet, 3))).toContain("export-sheet-dwg");
  });

  it("keeps the CAD link recipe first when the user asks to link a drawing", () => {
    expect(searchReference("link CAD")[0]?.name).toBe("CAD link");
  });

  // #802: the IFC recipe said "a script can't write or read a file" while documents.exportModel wrote IFC.
  it.each(["IFC export", "export ifc", "ifc 4.3"])('"%s" finds the IFC export entry: a script call, IFC 4.3 only', (query) => {
    const hit = searchReference(query)[0];
    expect(hit?.name).toBe("IFC export");
    expect(summaryOf(hit)).toContain("IFC 4.3");
    expect(summaryOf(hit)).toContain("documents.exportModel");
    expect(summaryOf(hit)).not.toContain("can't write");
    const recipe = KIT_RECIPES.find((r) => r.name === hit?.name);
    expect(recipe?.uses).toContain("documents.exportModel");
    expect(recipe?.example).toContain('format: "ifc"');
    expect(recipe?.steps.join(" ")).toContain("scope: { level: levelId }");
    expect(recipe?.steps.join(" ")).toContain("scope: { view: viewId }");
    expect(recipe?.steps.join(" ")).toContain("Export IFC");
  });

  it.each(["import ifc", "ifc import", "link a model", "upload IFC", "IFC upload", "attach IFC", "upload IFC in chat"])('"%s" finds the IFC import entry: an app step, no file read by a script', (query) => {
    const hit = searchReference(query)[0];
    expect(hit?.name).toBe("IFC import (app step)");
    expect(summaryOf(hit)).toContain("can't read");
    const steps = KIT_RECIPES.find((r) => r.name === hit?.name)?.steps.join(" ");
    expect(steps).toContain("Linked models");
    expect(steps).toContain("Upload and link");
    expect(steps).toContain("extract it first");
  });

  // #802: the runner refuses `reads: { kinds: "all" }` (kinds is a list); the whole model is `reads: { all: true }`.
  it("no recipe tells an agent to read kinds: \"all\"", () => {
    const naming = KIT_RECIPES.filter((r) => /kinds: "all"/.test([...r.steps, r.example].join(" "))).map((r) => r.name);
    expect(naming).toEqual([]);
    expect(KIT_RECIPES.find((r) => r.name === "Export 3D/DWG")?.steps.join(" ")).toContain("reads: { all: true }");
  });

  it("routes.along routes conduit (not tray), and routes.conduit and routes.ductBank are found by their trade words", () => {
    const along = KIT_ENTRIES.find((e) => e.name === "routes.along");
    expect(along?.summary).not.toMatch(/conduit or tray/);
    expect(along?.summary).toContain("duct, pipe or conduit run");
    expect(KIT_ENTRIES.find((e) => e.name === "routes.conduit")?.topics).toEqual(expect.arrayContaining(["emt", "pvc", "bend radius"]));
    expect(KIT_ENTRIES.find((e) => e.name === "routes.ductBank")?.topics).toEqual(expect.arrayContaining(["duct bank", "below grade"]));
  });
});

it.each(["RFI sheet", "drawing reference"])("finds how to pin an RFI to a drawing for %s", (query) => {
  expect(names(searchReference(query, 3))).toContain("documents.addQuestion");
});

it.each([
  "check classification codes on cost report",
  "unknown classification code",
  "mixed classification system",
  "missing classification code in estimate",
])('"%s" finds cost.checkReport in the first three results', (query) => {
  expect(names(searchReference(query, 3))).toContain("cost.checkReport");
});

it.each(["latest revision of drawing", "latest underlay", "linked drawing revision", "supersedes revision"])("finds documents.latestUnderlay for %s", (query) => {
  expect(names(searchReference(query, 3))).toContain("documents.latestUnderlay");
});

it.each(["windows from plan", "DWG plan", "DXF plan", "glazing break", "hingeSide"])("finds documents.readPlan for %s", (query) => {
  expect(names(searchReference(query, 3))).toContain("documents.readPlan");
});

it.each(["multi-level plan set", "residual per level", "one plan per level", "stacked walls"])("finds documents.readPlanSet for %s", (query) => {
  expect(names(searchReference(query, 3))).toContain("documents.readPlanSet");
});
