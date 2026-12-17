/**
 * @jest-environment node
 *
 * #1238: `documents.autoTag` tags structural members from a script. The precast-framing-tags
 * example tags every column, inverted-tee girder and double tee on a framing plan with its
 * piece mark, one tag per piece (`dedupeBy: "mark"`). A second script on the saved model adds
 * nothing, and a member with no mark is reported (`no_mark`), never tagged "?".
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, tagLines, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, documents, runScript, sliceModel, units, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import precastFramingTags from "../examples/precast-framing-tags";

installFirstPartyAddOns();

function runCmds(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}

async function exec(model: ModelState, script: ScriptDefinition): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:autotag-structural" }));
  if (output.kind !== "edits") throw new Error(`Script failed: ${JSON.stringify(output)}`);
  return { output, model: runCmds(model, output.batches) };
}

const report = <T>(output: ScriptOutput, label: string): T => {
  const row = output.report?.find((r) => r.label === label);
  if (!row) throw new Error(`Missing report row '${label}'`);
  return row.value as T;
};

const empty = (): ModelState => ({ modelId: "autotag-structural", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
type PlacedTag = Parameters<typeof tagLines>[1];
/** Tags placed in views: drawing items of shape "tag". */
const tagsOf = (model: ModelState): { readonly view: string; readonly tag: PlacedTag }[] =>
  Object.values(model.elements).flatMap((el) => {
    const item = el as unknown as { kind: string; shape?: string; ownerId?: string; tag?: PlacedTag };
    return item.kind === "drawing_item" && item.shape === "tag" && item.tag ? [{ view: item.ownerId ?? "", tag: item.tag }] : [];
  });
const markOf = (el: BimElement | undefined): string | undefined => {
  const values = el && "values" in el ? (el.values as Record<string, unknown> | undefined) : undefined;
  return typeof values?.mark === "string" ? values.mark : undefined;
};

describe("documents.autoTag: structural members (#1238)", () => {
  it("tags every column, IT girder and double tee once by its piece mark", async () => {
    const { output, model } = await exec(empty(), precastFramingTags);
    const tags = tagsOf(model);
    const printed = tags.map(({ tag }) => (tagLines(model, tag) ?? []).join(" "));
    expect(printed.sort()).toEqual(["C1A", "C1B", "C1C", "C2A", "C2B", "C2C", "DT-101", "DT-102", "DT-103", "DT-104", "IT-11", "IT-12", "IT-21", "IT-22"]);
    expect(printed).not.toContain("?");

    const facts = report<{ tagged: number; samePiece: number; unplaced: string[] }>(output, "Tags");
    // 4 DTs: flange + 2 stems each, one tagged, 2 more of the same piece skipped.
    expect(facts).toEqual({ tagged: 14, samePiece: 8, unplaced: [] });

    // Each piece mark has exactly one tag.
    const byMark = new Map<string, number>();
    for (const { tag } of tags) {
      const mark = markOf(model.elements[tag.elementId]) ?? "";
      byMark.set(mark, (byMark.get(mark) ?? 0) + 1);
    }
    expect([...byMark.values()].every((n) => n === 1)).toBe(true);
  });

  it("adds nothing on a second run, and reports a mark-less beam as no_mark", async () => {
    const { model: framed } = await exec(empty(), precastFramingTags);
    const view = Object.values(framed.elements).find((el) => el.kind === "view" && el.name === "Level 2 - Precast Framing")!;
    const level = Object.values(framed.elements).find((el) => el.kind === "level")!;
    const again = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        building.beam(ctx, { id: "spandrel", level: level.id, from: { x: units.ft(10), y: units.ft(-3) }, to: { x: units.ft(50), y: units.ft(-3) }, width: units.in(8), depth: units.in(30) });
        const done = documents.autoTag(ctx, { view: view.id, categories: ["beam", "column", "slab"], dedupeBy: "mark" });
        ctx.report("again", { tagged: done.tagged, skipped: done.skipped.map((s) => ({ id: s.elementId, code: s.code })) });
      },
    });
    const { output, model } = await exec(framed, again);
    const facts = report<{ tagged: number; skipped: { id: string; code?: string }[] }>(output, "again");
    expect(facts.tagged).toBe(0);
    expect(facts.skipped).toContainEqual({ id: "spandrel", code: "no_mark" });
    expect(facts.skipped.filter((s) => s.code === undefined)).toEqual([]);
    expect(tagsOf(model)).toHaveLength(14);
  });
});
