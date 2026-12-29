/**
 * @jest-environment node
 *
 * Showcase G-984 (#2273): the hard clashes on Level 2 as BCF 3.0 topics, one
 * live block. The block stores the template and its options, never the rows.
 * Its topic GUIDs and GlobalIds follow the kernel's rules the `bcf` export
 * writes with (bim-ifc's bcf-findings and IFC GlobalId tests hold the writer
 * to them); clearing a clash changes the print, and undo restores it.
 */
import "@permitzip/bim-ifc";
import { drawingCaps, bcfFindingTopicGuidIn, buildSheetSceneFor, elementsOfKind, preferredIfcGlobalId, projectNamespace, planCommit, sceneToSvg, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withDefaultModelStatePacks } from "@permitzip/bim-kernel/packs";
import { evaluateGroupedLint } from "@permitzip/bim-lint";
import { BCF_CLASH_TOPICS_SHEET_ID, bcfClashTopicsSheetSpec } from "@permitzip/bim-pack-architecture";
import { BCF_CLASH_TOPICS_BLOCK, BCF_CLASH_TOPICS_GROUP, BCF_CLASH_TOPICS_SHEET } from "../../bim-first-party/src/seed/showcase-bcf-clash-topics";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";

const actor = { id: "g984-test", name: "BCF clash topics test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `g984-${command.type}-${head.revision}`, baseRevision: head.revision, actor, command }, () => "2026-12-28T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, BCF_CLASH_TOPICS_SHEET, { projectName: "Showcase" }));
const textOf = (svg: string) => [...svg.matchAll(/>([^<>]+)</g)].map((x) => x[1]).join(" ").replace(/\s+/g, " ");
const { rule, level, limit } = BCF_CLASH_TOPICS_GROUP;
const page = (m: ModelState) => {
  const p = withDefaultModelStatePacks(m, () => evaluateGroupedLint(m, { page: { group: { rule, level }, limit } }, true)).page;
  if (p?.status !== "available") throw new Error(`No page: ${JSON.stringify(p)}`);
  return p;
};

describe("Showcase G-984: hard clashes as BCF 3.0 topics", () => {
  const freshShowcase = withShowcaseFixture();

  it("stores the template and the group, not the rows", () => {
    const model = freshShowcase("showcase-g984-stored");
    expect(model.elements[BCF_CLASH_TOPICS_SHEET]).toMatchObject({ kind: "sheet", number: "G-984" });
    const block = model.elements[BCF_CLASH_TOPICS_BLOCK];
    if (block?.kind !== "drawing_item" || block.shape !== "field_block") throw new Error("G-984 has no live block");
    expect(block.block?.calc).toEqual({ template: BCF_CLASH_TOPICS_SHEET_ID, options: { rule, level, limit, projectId: "local" } });
    const notes = elementsOfKind(model.elements, "drawing_item").filter((d) => d.ownerId === BCF_CLASH_TOPICS_SHEET && d.shape === "text");
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("prints the topic GUID and IFC GlobalIds of each finding, by the rules the bcf export writes with", () => {
    const model = freshShowcase("showcase-g984-print");
    const p = page(model);
    expect(p.findings).toHaveLength(limit);
    const spec = bcfClashTopicsSheetSpec(model, { options: { rule, level, limit, projectId: "local" } });
    if ("refused" in spec) throw new Error(spec.refused);
    const rows = spec.sections?.[0]?.rows ?? [];
    expect(rows.map((r) => r[2])).toEqual(p.findings.map((f) => f.message));
    expect(spec.title).toBe(`${rule} on ${level} as BCF 3.0 topics: ${limit} of ${p.total}`);

    const ns = projectNamespace("local");
    expect(rows.map((r) => r[1])).toEqual(p.findings.map((f) => bcfFindingTopicGuidIn(ns, f.id)));
    // Redraw the same model with a smaller page and then restore the original page.
    const redraw = (size: number) => {
      const next = bcfClashTopicsSheetSpec(model, { options: { rule, level, limit: size, projectId: "local" } });
      if ("refused" in next) throw new Error(next.refused);
      return next.sections?.[0]?.rows;
    };
    expect(redraw(1)).toEqual(rows.slice(0, 1));
    expect(redraw(limit)).toEqual(rows);
    for (const [i, f] of p.findings.entries()) {
      for (const id of f.elements) expect(rows[i]![4]).toContain(`${id} ${preferredIfcGlobalId(model.elements[id]!, ns)}`);
      expect(rows[i]![3]).toBe(`Clash, ${f.severity === "error" ? "Error" : f.severity === "warning" ? "Warning" : "Info"}`);
    }
    const text = textOf(print(model));
    // A narrow column wraps a GUID over two lines.
    const joined = text.replace(/\s+/g, "");
    expect(joined).toContain(drawingCaps(bcfFindingTopicGuidIn(ns, p.findings[0]!.id)));
    for (const finding of p.findings) {
      for (const id of finding.elements) expect(joined).toContain(preferredIfcGlobalId(model.elements[id]!, ns));
    }
    expect(text).not.toMatch(/NaN|undefined/i);
  });

  it("redraws when a listed clash is cleared, and undo restores the identical print", () => {
    const model = freshShowcase("showcase-g984-live");
    const before = print(model);
    const target = page(model).findings[0]!.elements[0]!;
    const { model: edited, changeset } = commit(model, { type: "delete_elements", ids: [target] } as Command);
    expect(print(edited)).not.toBe(before);
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision } as Command, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("refuses options it does not take, by name", () => {
    const model = freshShowcase("showcase-g984-refused");
    expect(bcfClashTopicsSheetSpec(model, { options: { rules: "x" } })).toEqual({ refused: expect.stringContaining("rules is not one of them") });
    expect(bcfClashTopicsSheetSpec(model, { options: { limit: 0 } })).toEqual({ refused: expect.stringContaining("limit is a whole number") });
  });
});
