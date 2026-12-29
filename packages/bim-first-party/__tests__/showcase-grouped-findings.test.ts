/**
 * @jest-environment node
 *
 * Showcase G-957 (#2351) draws the grouped coordination findings live, with the
 * first page of one group: the block holds the template and its options, never
 * the counts. The page it prints is the page `checks.groupedClashReport` gives
 * (same rows, same order); an edit that clears a clash changes the print, and
 * undo restores the identical print.
 */
import { drawingCaps, buildSheetSceneFor, elementsOfKind, planCommit, sceneToSvg, sheetDependsOn, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withDefaultModelStatePacks } from "@permitzip/bim-kernel/packs";
import { evaluateGroupedLint } from "@permitzip/bim-lint";
import { GROUPED_FINDINGS_SHEET_ID, groupedFindingsSheetSpec } from "@permitzip/bim-pack-architecture";
import { GROUPED_FINDINGS_BLOCK, GROUPED_FINDINGS_PAGE, GROUPED_FINDINGS_SHEET } from "../src/seed/showcase-grouped-findings";
import { withShowcaseFixture } from "../testing/showcase";

const actor = { id: "g957-test", name: "Grouped findings test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `g957-${command.type}-${head.revision}`, baseRevision: head.revision, actor, command }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, GROUPED_FINDINGS_SHEET, { projectName: "Showcase" }));
const textOf = (svg: string) => [...svg.matchAll(/>([^<>]+)</g)].map((x) => x[1]).join(" ").replace(/\s+/g, " ");
const { rule, level, limit } = GROUPED_FINDINGS_PAGE;
const read = (m: ModelState) => withDefaultModelStatePacks(m, () => evaluateGroupedLint(m, { page: { group: { rule, level }, limit } }, true));

describe("Showcase G-957: grouped findings, one rule a page at a time", () => {
  const freshShowcase = withShowcaseFixture();

  it("does not start another report while checking sheets, and observes other sheets", () => {
    const model = freshShowcase("showcase-g957-check-drawing");
    const other = elementsOfKind(model.elements, "sheet").find(sheet => sheet.id !== GROUPED_FINDINGS_SHEET);
    if (!other) throw new Error("Missing second sheet");
    expect(sheetDependsOn(model, GROUPED_FINDINGS_SHEET)(other.id, other)).toBe(true);
    let nested: ReturnType<typeof groupedFindingsSheetSpec> | undefined;
    const projected = { ...model, get elements() {
      nested ??= groupedFindingsSheetSpec(model, { options: { ruleset: "coordination" } });
      return model.elements;
    } };
    expect(groupedFindingsSheetSpec(projected, { options: {} })).not.toHaveProperty("refused");
    expect(nested).toEqual({ refused: expect.stringContaining("already checking") });
    expect(groupedFindingsSheetSpec(model, { options: {} })).not.toHaveProperty("refused");
  });

  it("stores the template and the group to page, not the counts", () => {
    const model = freshShowcase("showcase-g957-stored");
    expect(model.elements[GROUPED_FINDINGS_SHEET]).toMatchObject({ kind: "sheet", number: "G-957" });
    const block = model.elements[GROUPED_FINDINGS_BLOCK];
    if (block?.kind !== "drawing_item" || block.shape !== "field_block") throw new Error("G-957 has no live block");
    expect(block.block?.calc).toEqual({ template: GROUPED_FINDINGS_SHEET_ID, options: { rule, level, limit } });
    const notes = elementsOfKind(model.elements, "drawing_item").filter((d) => d.ownerId === GROUPED_FINDINGS_SHEET && d.shape === "text");
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes)).not.toMatch(/\b\d+ (findings|more)\b/i);
  });

  it("prints the groups and the same first page the script read gives, with how many more remain", () => {
    const model = freshShowcase("showcase-g957-print");
    const report = read(model);
    const page = report.page;
    if (page?.status !== "available") throw new Error(`No page: ${JSON.stringify(page)}`);
    // The Showcase has more hard clashes on Level 2 than one page holds, so the sheet shows the "more remain" line.
    expect(page.total).toBeGreaterThan(limit);
    expect(page.findings).toHaveLength(limit);
    expect(page.next).toEqual({ revision: model.revision, offset: limit, listDigest: expect.stringMatching(/^[a-f0-9]{64}$/), lastId: page.findings[limit - 1]!.id });

    const spec = groupedFindingsSheetSpec(model, { options: { rule, level, limit } });
    if ("refused" in spec) throw new Error(spec.refused);
    const pageSection = spec.sections?.find((s) => s.title.startsWith(`${rule} on ${level}`));
    expect(pageSection?.title).toBe(`${rule} on ${level}: findings 1 to ${limit} of ${page.total}`);
    expect(pageSection?.rows.map((r) => r[0])).toEqual(page.findings.map((_, i) => String(i + 1)));
    expect(pageSection?.rows.map((r) => r[3])).toEqual(page.findings.map((f) => f.message));
    expect(spec.sections?.find((s) => s.title === "Next page")?.rows).toEqual([[String(page.total - limit), "pass the page's next back as page.after"]]);
    const groups = spec.sections?.find((s) => s.title.startsWith("By rule and level"));
    expect(groups?.rows.find((r) => r[0] === rule && r[1] === level)?.[2]).toBe(String(page.total));
    expect(spec.title).toContain(`${report.total} findings`);

    const text = textOf(print(model));
    expect(text).toContain(`FINDINGS 1 TO ${limit} OF ${page.total}`);
    expect(text).toContain("NEXT PAGE");
    expect(text).toContain(drawingCaps(page.findings[0]!.elements[0]!));
    expect(text).not.toMatch(/NaN|undefined/);
  });

  it("redraws when a clash on the paged level is cleared, and undo restores the identical print", () => {
    const model = freshShowcase("showcase-g957-live");
    const before = print(model);
    const first = read(model).page;
    if (first?.status !== "available" || !first.findings[0]) throw new Error("Showcase Level 2 has no hard clash");
    const target = first.findings[0].elements[0]!;
    expect(sheetDependsOn(model, GROUPED_FINDINGS_SHEET)(target, model.elements[target])).toBe(true);

    const { model: edited, changeset } = commit(model, { type: "delete_elements", ids: [target] } as Command);
    const after = print(edited);
    expect(after).not.toBe(before);
    const moved = read(edited).page;
    if (moved?.status !== "available") throw new Error("No page after the edit");
    expect(moved.total).toBeLessThan(first.total);
    expect(textOf(after)).toContain(`OF ${moved.total}`);
    // A cursor from before the edit is refused, not read as a shifted page.
    expect(withDefaultModelStatePacks(edited, () => evaluateGroupedLint(edited, { page: { group: { rule, level }, limit, after: first.next! } }, true)).page)
      .toMatchObject({ status: "stale_cursor", reason: "model_changed" });

    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision } as Command, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("refuses options it does not take, and a rule or level that is not there, by name", () => {
    const model = freshShowcase("showcase-g957-refused");
    const refused = (options: Readonly<Record<string, string | number | boolean>>) => {
      const spec = groupedFindingsSheetSpec(model, { options });
      return "refused" in spec ? spec.refused : null;
    };
    expect(refused({ rule, level, pages: 2 })).toMatch(/takes ruleset, rule, level and limit; pages is not one/);
    expect(refused({ rule })).toMatch(/Give rule and level together/);
    expect(refused({ rule, level, limit: 0 })).toMatch(/limit is a whole number from 1 to 50/);
    expect(refused({ ruleset: "everything" })).toMatch(/ruleset is one of/);
    expect(refused({ rule: "clash-hrad", level })).toMatch(/No lint rule is called "clash-hrad"/);
    expect(refused({ rule, level: "Level 22" })).toMatch(/No level is called "Level 22"/);
    // A known rule with nothing on that level prints an empty page, not a refusal.
    const spec = groupedFindingsSheetSpec(model, { options: { rule: "clash-hard", level: "Roof" } });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.find((s) => s.title === "Next page")?.rows).toEqual([["0", "this page reaches the last one"]]);
  });
});
