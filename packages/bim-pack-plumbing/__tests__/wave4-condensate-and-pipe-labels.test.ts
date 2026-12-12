/**
 * @jest-environment node
 *
 * Wave 4 (#836): condensate risers are first-class stacks end to end (found,
 * named, renumbered, re-coded and deleted through the stack commands that
 * `plumbing.manageStack` sends), and plan run labels honour a project
 * `defaultFor: ["pipe"]` tag style with short material codes, including after
 * the label is placed as a tag, while views can hide run labels and run
 * insulation graphics independently.
 */
import { buildViewScene, commandSchema, executeCommand, fieldText, tagLines, withUpgradePolicy, type ModelState, type TagSpec } from "@permitzip/bim-kernel";
import { stackAt, stacksOf } from "../src";
import { stackRisers } from "../../bim-kernel/__tests__/fixtures/stack-risers";

const FT = 304.8;
const IN = 25.4;
const CD = { id: "sys-cd", kind: "condensate" as const, name: "Condensate Drain" };

function withCondensateRiser() {
  const b = stackRisers();
  b.ok({
    type: "route_run",
    idPrefix: "cd",
    levelId: "lvl-1",
    domain: "pipe",
    size: { shape: "pipe" as const, nominalMm: 1.25 * IN, material: "pvc" as const },
    elevationMm: 2 * FT,
    system: CD,
    points: [
      { x: 44 * FT, y: 0, elevationMm: 2 * FT },
      { x: 44 * FT, y: 0, elevationMm: 30 * FT },
    ],
  });
  const cd = stacksOf(b.head.elements).stacks.find((s) => s.systemId === CD.id);
  if (!cd) throw new Error("no condensate stack");
  return { b, cd };
}

describe("condensate stacks through the stack commands", () => {
  it("names, edits and deletes a condensate stack like any drainage stack", () => {
    const { b, cd } = withCondensateRiser();
    expect(cd.systemCode).toBe("CD");
    expect(cd.dfuAtBase).toBeNull();

    b.ok({ type: "name_stacks", stacks: [{ stackId: "stk-cd1", pipeId: cd.key, number: "CD-1", name: "AHU-1 Condensate", serves: "AHU" }] });
    expect(stackAt(b.head.elements, cd.key)?.tag).toBe('1-1/4"//CD/AHU//CD-1');

    b.ok({ type: "edit_stack", stackId: "stk-cd1", number: "CD-2", systemCode: "C" });
    const edited = stackAt(b.head.elements, cd.key);
    expect(edited?.number).toBe("CD-2");
    expect(edited?.systemCode).toBe("C");
    expect(edited?.systemCodeTyped).toBe(true);

    b.ok({ type: "delete_stacks", stackIds: ["stk-cd1"] });
    expect(stackAt(b.head.elements, cd.key)?.number ?? null).toBeNull();
  });

  it("still refuses a pipe that isn't a vertical stack pipe, naming condensate among the kinds", () => {
    const { b } = withCondensateRiser();
    expect(b.refused({ type: "name_stacks", stacks: [{ stackId: "stk-x", pipeId: "cw-s1" }] })).toMatch(/sanitary, vent, storm, or condensate/);
  });
});

function planModel(): { m: ModelState; seg: string } {
  const b = stackRisers();
  b.ok({
    type: "route_run",
    idPrefix: "cdh",
    levelId: "lvl-1",
    domain: "pipe",
    size: { shape: "pipe" as const, nominalMm: 1 * IN, material: "pvc" as const },
    elevationMm: 9 * FT,
    system: CD,
    insulation: { kind: "fiberglass", thicknessMm: 12.7 },
    points: [
      { x: 2 * FT, y: 30 * FT },
      { x: 30 * FT, y: 30 * FT },
    ],
  } as never);
  b.ok({ type: "create_view", viewId: "v-cd", name: "Condensate plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 }, crop: { min: { x: -2 * FT, y: 24 * FT }, max: { x: 34 * FT, y: 36 * FT } } } as never);
  const seg = Object.keys(b.head.elements).find((id) => id.startsWith("cdh") && b.head.elements[id]?.kind === "run_segment");
  if (!seg) throw new Error("no condensate branch");
  return { m: b.head, seg };
}

function run(m: ModelState, command: Record<string, unknown>): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command)));
  if (!res.ok) throw new Error(`${String(command.type)} failed: ${(res as { error: { message: string } }).error.message}`);
  return { ...res.model, revision: (m.revision + 1) as ModelState["revision"] };
}

const texts = (m: ModelState, viewId: string) => buildViewScene(m, viewId).scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
const lineCount = (m: ModelState, viewId: string) => buildViewScene(m, viewId).scene.primitives.filter((p) => p.kind === "line").length;

describe("pipe run labels: default tag style, short codes and granular hiding", () => {
  it("exposes the short material code and keeps the verbose default when no pipe style is saved", () => {
    const { m, seg } = planModel();
    expect(fieldText(m.elements, seg, "pipe.material_code")).toBe("PVC");
    expect(texts(m, "v-cd")).toContain('1" PVC');
  });

  it("formats auto labels and the placed tag with a defaultFor pipe style", () => {
    const { m: base, seg } = planModel();
    const styled = run(base, { type: "create_tag_style", styleId: "tst-pipe-code", name: "Pipe code", lines: ["{pipe.size}{pipe.material_code}"], appliesTo: ["pipe"], defaultFor: ["pipe"] });
    expect(texts(styled, "v-cd")).toContain('1"PVC');
    const tagged = run(styled, { type: "add_drawing_item", itemId: "tag-cd", ownerId: "v-cd", shape: "tag", points: [{ x: 16 * FT, y: 32 * FT }], tag: { elementId: seg, template: "pipe_size", leader: false } });
    const moved = run(tagged, { type: "update_drawing_item", itemId: "tag-cd", points: [{ x: 18 * FT, y: 33 * FT }] });
    const spec = (moved.elements["tag-cd"] as { tag: TagSpec }).tag;
    expect(tagLines(moved, spec)).toEqual(['1"PVC']);
  });

  it("hides run insulation graphics in the view while the insulation stays on the pipe", () => {
    const { m, seg } = planModel();
    const hidden = run(m, { type: "set_view_properties", viewId: "v-cd", props: { hideDrafting: ["run_insulation"] } });
    expect(lineCount(hidden, "v-cd")).toBeLessThan(lineCount(m, "v-cd"));
    const el = hidden.elements[seg];
    expect(el?.kind === "run_segment" && el.insulation !== undefined).toBe(true);
    // Run labels stay unless asked for.
    expect(texts(hidden, "v-cd")).toContain('1" PVC');
  });
});
