/**
 * @jest-environment node
 *
 * Reference geometry and its automatic labels are separate on a trade's plan (#408). `showReferenceDisciplines: ["all"]`
 * printed every other trade's sizes along with their members. It now brings in the members alone; `referenceLabels` asks
 * for the labels.
 */
import { inflateSync } from "node:zlib";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { renderSheetPdf } from "../src/pdf";
import {
  buildSheetSceneFor, commandSchema, executeCommand, resolveViewElement, sceneToSvg, visibleViewLevelElements, withUpgradePolicy,
  DEFAULT_SETTINGS, VIEW_REFERENCE_LABELS_FEATURE, type ModelState, type ViewElement,
} from "@permitzip/bim-kernel";

installFirstPartyAddOns();

const FT = 304.8;
type Step = Record<string, unknown> & { type: string };
const attempt = (m: ModelState, command: Step, reads: (feature: string) => boolean = () => true) => withUpgradePolicy(reads, () => executeCommand(m, commandSchema.parse(command)));
function run(m: ModelState, ...commands: Step[]): ModelState {
  return commands.reduce((model, command) => {
    const r = attempt(model, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
  }, m);
}
const beam = (elementId: string, yFt: number, section: string, partition?: Record<string, unknown>): Step => ({
  type: "create_element", elementId, kind: "beam", levelId: "l1", classId: "struct.beam_steel", label: section, values: { "struct.section": section, mark: elementId.toUpperCase() },
  placement: { kind: "line", start: { x: 0, y: yFt * FT }, end: { x: 20 * FT, y: yFt * FT } }, size: { widthMm: 150, depthMm: 400 }, ...partition,
});
/** Two steel beams at the plan's level, one of them 10 ft up, and a duct with its own label. */
function floor(): ModelState {
  return run({ modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 },
    beam("low", 2, "W16X26"),
    { ...beam("high", 8, "W18X35"), baseOffsetMm: 10 * FT },
    { type: "route_run", idPrefix: "supply", levelId: "l1", domain: "duct", size: { shape: "round", diameter: 304.8 }, elevationMm: 2 * FT, system: { id: "sa", kind: "supply_air", name: "SA" }, points: [{ x: 0, y: 5 * FT }, { x: 20 * FT, y: 5 * FT }] });
}
function withPlan(props: Record<string, unknown>, before: Step[] = []): ModelState {
  return run(floor(), ...before,
    { type: "create_view", viewId: "v", name: "Plan", viewType: "floor_plan", crop: { min: { x: -5 * FT, y: -5 * FT }, max: { x: 25 * FT, y: 15 * FT } }, props: { level: "Level 1", scale: 48, cutHeightMm: 4 * FT, discipline: "mechanical", ...props } },
    { type: "create_sheet", sheetId: "s1", number: "M-1", name: "PLAN" },
    { type: "place_viewport", viewportId: "vp", sheetId: "s1", viewId: "v", center: { x: 300, y: 300 }, scale: 48 });
}
const scene = (m: ModelState) => buildSheetSceneFor(m, "s1", { projectName: "Test" });
const labels = (m: ModelState) => { const svg = sceneToSvg(scene(m)); return ["W16", "W18"].filter((w) => new RegExp(`>${w}[×X]`).test(svg)); };
const drawn = (m: ModelState) => { const ids = new Set<string>(visibleViewLevelElements(m, resolveViewElement(m.elements, m.elements.v as ViewElement)).map((e) => e.id)); return ["low", "high", "supply-s1"].filter((id) => ids.has(id)); };
const set = (props: Record<string, unknown>): Step => ({ type: "set_view_properties", viewId: "v", props });

describe("a mechanical plan over steel", () => {
  it.each([
    ["no list", {}, ["low", "supply-s1"], []],
    ["an empty list", { showReferenceDisciplines: [] }, ["low", "supply-s1"], []],
    ["another discipline", { showReferenceDisciplines: ["architecture"] }, ["low", "supply-s1"], []],
    ["the framing's, named", { showReferenceDisciplines: ["structure"] }, ["low", "high", "supply-s1"], ["W16", "W18"]],
    ["all", { showReferenceDisciplines: ["all"] }, ["low", "high", "supply-s1"], []],
    ["all, and the framing's named with it", { showReferenceDisciplines: ["all", "structure"] }, ["low", "high", "supply-s1"], ["W16", "W18"]],
  ])("%s", (_, props, members, sizes) => {
    const m = withPlan(props);
    expect(drawn(m)).toEqual(members);
    expect(labels(m)).toEqual(sizes);
  });

  it.each([
    ["asks for one discipline's", { showReferenceDisciplines: ["all"], referenceLabels: ["structure"] }, ["W16", "W18"]],
    ["asks for every one", { showReferenceDisciplines: ["all"], referenceLabels: ["all"] }, ["W16", "W18"]],
    ["asks for a discipline that isn't there", { showReferenceDisciplines: ["all"], referenceLabels: ["civil"] }, []],
    ["turns off a named discipline's", { showReferenceDisciplines: ["structure"], referenceLabels: [] }, []],
    ["labels what already shows, and shows nothing more", { referenceLabels: ["structure"] }, ["W16"]],
  ])("referenceLabels %s", (_, props, sizes) => {
    const m = withPlan(props);
    expect(labels(m)).toEqual(sizes);
    expect(drawn(m)).toEqual(drawn(withPlan({ ...props, referenceLabels: undefined })));
  });

  it("prints a category the view draws as its own", () => {
    expect(labels(withPlan({ showReferenceDisciplines: ["all"], categoryOverrides: { structure: { halftone: false } } }))).toEqual(["W16", "W18"]);
  });

  it("keeps its own run's label and a tag placed on another trade's beam", () => {
    const words = (m: ModelState) => [...sceneToSvg(scene(m)).matchAll(/>([^<>]+)<\/text>/g)].map(([, t]) => t);
    const off = withPlan({ showReferenceDisciplines: [] });
    const own = words(off);
    expect(own.some((t) => /12/.test(t ?? ""))).toBe(true);
    const m = run(withPlan({ showReferenceDisciplines: ["all"] }), { type: "add_drawing_item", itemId: "tag", ownerId: "v", shape: "tag", points: [{ x: 10 * FT, y: 0 }], tag: { elementId: "low", template: "mark", leader: false } });
    expect(words(m)).toEqual(expect.arrayContaining(own));
    expect(words(m).filter((t) => t?.includes("LOW"))).toHaveLength(1);
    expect(labels(m)).toEqual([]);
  });
});

it("leaves the framing's own plan, and a plan for no discipline, as they were", () => {
  for (const discipline of ["structure", undefined]) for (const referenceLabels of [undefined, []]) {
    expect(labels(withPlan({ discipline, showReferenceDisciplines: ["all"], referenceLabels }))).toEqual(["W16", "W18"]);
  }
});

it("prints the PDF as the sheet draws it", async () => {
  // The PDF's own drawing operators, without its file ids and dates.
  const pdf = async (props: Record<string, unknown>) => {
    const { bytes } = await renderSheetPdf(scene(withPlan(props)), { title: "M-1", snapshotSha256: "0".repeat(64), modelRevision: 1, renderer: "test" });
    return [...Buffer.from(bytes).toString("latin1").matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].flatMap(([, body]) => {
      try { return [inflateSync(Buffer.from(body ?? "", "latin1")).toString("latin1")]; } catch { return []; }
    }).filter((s) => /\bBT\b/.test(s)).join("\n").match(/\bTj\b/g)?.length ?? 0;
  };
  const [plain, all, asked] = await Promise.all([pdf({ showReferenceDisciplines: ["all"], referenceLabels: [] }), pdf({ showReferenceDisciplines: ["all"] }), pdf({ showReferenceDisciplines: ["all"], referenceLabels: ["structure"] })]);
  expect(plain).toBeGreaterThan(0);
  expect(all).toBe(plain);
  expect(asked).toBeGreaterThan(all);
});

describe("the setting", () => {
  it("comes from a template that sets the discipline, and null goes back to the named list", () => {
    const template = (props: Record<string, unknown>): Step => ({ type: "create_view_template", viewTemplateId: "t1", name: "Mechanical plans", locks: ["discipline"], props });
    const m = withPlan({ viewTemplateId: "t1" }, [template({ discipline: "mechanical", showReferenceDisciplines: ["all"] })]);
    expect(labels(m)).toEqual([]);
    const after = run(m, { type: "update_view_template", viewTemplateId: "t1", props: { referenceLabels: ["structure"] } });
    expect(labels(after)).toEqual(["W16", "W18"]);
    expect(labels(run(after, { type: "update_view_template", viewTemplateId: "t1", props: { referenceLabels: null } }))).toEqual([]);
    const named = withPlan({ showReferenceDisciplines: ["structure"], referenceLabels: [] });
    const cleared = run(named, set({ referenceLabels: null }));
    expect((cleared.elements.v as ViewElement).props).not.toHaveProperty("referenceLabels");
    expect(labels(cleared)).toEqual(["W16", "W18"]);
  });

  it("is refused while an older server or page is on the model, and changes nothing", () => {
    const m = withPlan({ showReferenceDisciplines: ["all"] });
    const old = attempt(m, set({ referenceLabels: ["structure"] }), (f) => f !== VIEW_REFERENCE_LABELS_FEATURE);
    expect(old.ok ? "" : old.error.message).toMatch(/older version/);
    expect(labels(m)).toEqual([]);
  });
});
