/** @jest-environment node */
import {
  asElementId, branchApprovalsOf, DEFAULT_SETTINGS, drawingSetupOf, executeCommand, independentFork, organizationOf, projectParametersOf, titleBlocksInUse, validateModel, withUpgradePolicy,
  type BimElement, type Command, type ModelState, type Revision, type Sheet, type TitleBlockRow, type Wall,
} from "../src";
import { titleBlockRowSchema } from "../src/drawing/title-block-definition";

const font = (weight: number) => ({ family: "Liberation Sans", weight, file: "/fonts/sample.ttf", capHeight: 0.716 });
const row = (id: string, revision = 1): TitleBlockRow => titleBlockRowSchema.parse({
  id, revision, name: "Sample Studio strip",
  definition: {
    schema: 1, paperName: "ARCH D", paperMm: { x: 914.4, y: 609.6 },
    marginsMm: { top: 10, right: 10, bottom: 10, left: 20 }, orientation: "right", stripWidthMm: 70,
    colors: { ink: "#000000", label: "#4D4D4D", accent: "#000000", tint: "#FFFFFF" },
    fonts: { display: font(700), displayBold: font(700), body: font(400) },
    lines: { borderMm: 0.5, dividerMm: 0.2, ruleMm: 0.18, accentRuleMm: 0.5 },
    slots: [{ kind: "sheet_data", heightMm: 30 }],
  },
});

function build(commands: readonly Command[]): ModelState {
  let model: ModelState = { modelId: "sample-project", revision: 0 as Revision, elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
  for (const command of commands) {
    const before = model;
    const done = withUpgradePolicy(() => true, () => executeCommand(before, command));
    if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
    model = done.model;
  }
  return model;
}

const crop = { min: { x: 0, y: 0 }, max: { x: 10_000, y: 8_000 } };
const note = (itemId: string, ownerId: string): Command =>
  ({ type: "create_text_note", itemId, ownerId, at: { x: 40, y: 40 }, width: 80, paragraphs: [{ runs: [{ text: "GENERAL NOTES" }] }] });

const wall: Wall = {
  id: asElementId("wall-1"), kind: "wall", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "architecture" },
  start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thickness: 150, height: 3000, wallType: "Sample partition",
};

const drawn = build([
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_text_style", styleId: "txt-office", name: "Office note", textSizeMm: 3, background: "transparent", defaultFor: ["note"] },
  { type: "set_project_parameters", define: [{ key: "studio_job_code", label: "Job code", valueType: "text" }],
    values: { project_name: "Sample Warehouse", project_number: "P-104", engineer_name: "Sam Example", firm_name: "Sample Studio", studio_job_code: "J-77" } },
  { type: "create_sheet", sheetId: "s-1", number: "A-101", name: "Plan", titleBlockRow: row("studio:strip"),
    fields: { project_name: "Sample Warehouse", drawn_by: "SE", firm_name: "Sample Studio" } },
  { type: "create_view", viewId: "v-plan", name: "Level 1 plan", viewType: "floor_plan", crop, props: { level: "Level 1", scale: 48, hiddenElementIds: ["wall-1"] } },
  { type: "place_viewport", viewportId: "vp-plan", sheetId: "s-1", viewId: "v-plan", center: { x: 300, y: 250 }, scale: 48 },
  { type: "create_view", viewId: "v-detail", name: "Typical head", viewType: "detail", crop },
  note("note-sheet", "s-1"), note("note-detail", "v-detail"), note("note-plan", "v-plan"),
]);
const project: ModelState = { ...drawn, elements: { ...drawn.elements, "wall-1": wall } };

describe("a model's drawing setup", () => {
  const setup = drawingSetupOf(project, "office-standard");
  const sheet = setup.elements["s-1"] as Sheet;

  test("keeps levels, sheets, views, details, title blocks and styles in a valid new model", () => {
    expect(setup).toMatchObject({ modelId: "office-standard", revision: 0, connections: [], settings: project.settings });
    expect(Object.keys(setup.elements)).toEqual(expect.arrayContaining(["L1", "s-1", "v-plan", "vp-plan", "v-detail", "note-sheet", "note-detail"]));
    expect(sheet.props?.titleBlockRow).toEqual(row("studio:strip"));
    expect(organizationOf(setup).textStyleById.get("txt-office")?.entry).toMatchObject({ textSizeMm: 3, defaultFor: ["note"] });
    expect(validateModel(setup)).toEqual([]);
  });

  test("leaves the building behind, with the notes and hidden lists that name it", () => {
    expect(setup.elements["wall-1"]).toBeUndefined();
    expect(setup.elements["note-plan"]).toBeUndefined();
    expect(JSON.stringify(setup)).not.toContain("wall-1");
    expect(project.elements["wall-1"]).toBeDefined();
  });

  test("keeps the firm and its own fields, and none of the project's facts", () => {
    expect(projectParametersOf(setup).values).toEqual({ firm_name: "Sample Studio" });
    expect(projectParametersOf(setup).byKey.get("studio_job_code")?.label).toBe("Job code");
    expect(sheet.props?.fields).toEqual({ firm_name: "Sample Studio" });
    for (const fact of ["Sample Warehouse", "P-104", "Sam Example", "J-77"]) expect(JSON.stringify(setup)).not.toContain(fact);
  });

  test("a view that is about one left-out element goes, and its viewport with it", () => {
    const plan = project.elements["v-plan"]!;
    const scoped = { ...plan, props: { formSchedule: { kind: "panel", elementId: "wall-1" } } } as unknown as BimElement;
    const next = drawingSetupOf({ ...project, elements: { ...project.elements, "v-plan": scoped } }, "scoped");
    expect(next.elements["v-plan"]).toBeUndefined();
    expect(next.elements["vp-plan"]).toBeUndefined();
    expect((next.elements["s-1"] as Sheet).viewIds).not.toContain("v-plan");
  });

  test("an imported part type keeps the mesh it draws from, and no other mesh comes along", () => {
    const record = (id: string, kind: string, more: object) => ({ id, kind, version: 1, authoredRev: {}, ...more }) as unknown as BimElement;
    const elements = { ...project.elements,
      "mesh-a": record("mesh-a", "mesh_file", { mesh: {} }), "mesh-b": record("mesh-b", "mesh_file", { mesh: {} }),
      "type-a": record("type-a", "part_type", { definition: { model: { features: [{ body: { fileId: "mesh-a" } }] } } }) };
    const next = drawingSetupOf({ ...project, elements }, "imported");
    expect(Object.keys(next.elements)).toEqual(expect.arrayContaining(["type-a", "mesh-a"]));
    expect(next.elements["mesh-b"]).toBeUndefined();
  });

  test("a survey PDF or a photo placed on a sheet stays with the project it belongs to", () => {
    const sheetId = Object.values(project.elements).find((el) => el.kind === "sheet")?.id;
    const figure = (id: string, spec: object) => ({ id, kind: "drawing_item", version: 1, authoredRev: {}, ownerId: sheetId, shape: "figure", points: [{ x: 0, y: 0 }, { x: 50, y: 50 }], figure: spec }) as unknown as BimElement;
    const elements = { ...project.elements,
      photo: figure("photo", { kind: "image", image: { name: "Client site.png", mime: "image/png", uri: "data:image/png;base64,AAAA" } }),
      survey: figure("survey", { kind: "pdf", pdf: { name: "Client survey.pdf", fileId: "f-1" } }) };
    expect(JSON.stringify(drawingSetupOf({ ...project, elements }, "next"))).not.toMatch(/Client s/);
  });

  test("an element named like a setting doesn't take the views that use that word with it", () => {
    const named = (id: string) => ({ id, kind: "wall", version: 1, authoredRev: {} }) as unknown as BimElement;
    const words = { ...project.elements, scale: named("scale"), site: named("site"),
      "v-words": { id: "v-words", kind: "view", version: 1, authoredRev: {}, name: "Lighting", viewType: "floor_plan", props: { scale: 48, photometrics: { photometricsMode: "site" } } } as unknown as BimElement,
      "v-names": { id: "v-names", kind: "view", version: 1, authoredRev: {}, name: "One wall", viewType: "schedule", props: { formSchedule: { elementId: "site" } } } as unknown as BimElement };
    const next = drawingSetupOf({ ...project, elements: words }, "next");
    expect(next.elements["v-words"]).toBeDefined();
    expect(next.elements["v-names"]).toBeUndefined();
  });

  test("a kind this build doesn't know is left out", () => {
    const unknown = { id: "x-1", kind: "newer.record", version: 1, authoredRev: {}, client: "Example client" } as unknown as BimElement;
    expect(drawingSetupOf({ ...project, elements: { ...project.elements, "x-1": unknown } }, "newer").elements["x-1"]).toBeUndefined();
  });
});

test.each(["none", "none_including_merges"] as const)("a new model keeps drawing preferences and clears the source model’s %s rule", (branchApprovals) => {
  const model = build([]);
  const source: ModelState = { ...model, settings: { ...model.settings, branchApprovals } };
  for (const copy of [drawingSetupOf(source, "setup"), independentFork(source, "full")]) {
    expect(branchApprovalsOf(copy.settings)).toBe("each_step");
    expect(copy.settings.unitSystem).toBe("metric");
  }
  expect(branchApprovalsOf(source.settings)).toBe(branchApprovals);
});

test("title blocks in use come most used first, one entry per library block at its newest revision", () => {
  const sheets = [
    { number: "G-001", props: { titleBlock: "iso_a1_mutinybim" as const } },
    { number: "A-101", props: { titleBlockRow: row("studio:strip", 1) } },
    { number: "A-102", props: { titleBlockRow: row("studio:strip", 2) } },
    { number: "A-103", deleted: true },
  ];
  expect(titleBlocksInUse(sheets)).toEqual([
    { titleBlock: "arch_d_mutinybim", titleBlockRow: row("studio:strip", 2), sheetNumbers: ["A-101", "A-102"] },
    { titleBlock: "iso_a1_mutinybim", sheetNumbers: ["G-001"] },
  ]);
  expect(titleBlocksInUse([])).toEqual([]);
});
