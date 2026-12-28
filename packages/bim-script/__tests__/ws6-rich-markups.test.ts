/**
 * @jest-environment node
 *
 * WS-6 (#210) open-source executable-markup & rich agent sheet review helpers
 * in `@permitzip/bim-script/kit-markups`.
 */
import {
  DEFAULT_SETTINGS,
  SHEET_MARKUPS_FEATURE,
  documentIndex,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { defineScript, kitDeclarations, markups, runScript, sliceModel } from "../src/index";
import { searchReference } from "../src/reference";
import { typeCheck } from "./support/type-check";

const FEATURES = [SHEET_MARKUPS_FEATURE] as const;

function runCmd(model: ModelState, cmd: Command): ModelState {
  const res = withUpgradePolicy((f) => f === SHEET_MARKUPS_FEATURE, () => executeCommand(model, cmd));
  if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
  return { ...res.model, revision: (model.revision + 1) as Revision };
}

function makeSheetModel(): ModelState {
  let m: ModelState = {
    modelId: "ws6-markups-script-test",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  m = runCmd(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = runCmd(m, { type: "create_view", viewId: "view-1", name: "Level 1 Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } });
  m = runCmd(m, { type: "create_sheet", sheetId: "sheet-1", number: "P-101", name: "PLAN" });
  m = runCmd(m, { type: "place_viewport", viewportId: "vp-1", sheetId: "sheet-1", viewId: "view-1", center: { x: 300, y: 250 } });
  return m;
}

describe("bim-script WS-6 rich review markups & executable revisions", () => {
  it.each(["comment", "callout"] as const)("rejects missing or blank %s text before adding ink", async (kind) => {
    const model = makeSheetModel();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const at = { x: 120, y: 150 };
        const message = `markups.${kind} requires non-empty text`;
        expect(() => markups[kind](ctx, "P-101", { at, text: "" })).toThrow(message);
        expect(() => markups[kind](ctx, "P-101", { at, text: " \t " })).toThrow(message);
        // @ts-expect-error A JavaScript caller can omit the required text.
        expect(() => markups[kind](ctx, "P-101", { at })).toThrow(message);

        // A reviewer can still draw these marks without words.
        const end = { x: 180, y: 180 };
        markups.add(ctx, "P-101", { points: [at, end] });
        markups.arrow(ctx, "P-101", { from: at, to: end });
        markups.cloud(ctx, "P-101", { min: at, max: end });
      },
    });
    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "required-text" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const applied = runCmd(model, out.batches[0]!);
    const marks = documentIndex(applied).markupsBySheet.get("sheet-1") ?? [];
    expect(marks).toHaveLength(3);
    expect(marks.every((item) => item.markup?.note === undefined)).toBe(true);
  });

  it("creates callout, arrow, cloud, highlight, comment markups and attaches/updates executable revisions", async () => {
    const model = makeSheetModel();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport", "view", "drawing_item"] },
      parameters: {},
      run(ctx) {
        ctx.label("Place rich review markups with executable revision");
        const calloutId = markups.callout(ctx, "P-101", {
          id: "mk-callout",
          at: { x: 240, y: 210 },
          text: "Verify clearance to column",
          author: "Review Agent",
        });
        markups.arrow(ctx, "P-101", {
          id: "mk-arrow",
          from: { x: 180, y: 180 },
          to: { x: 220, y: 200 },
          note: "Shift route east",
        });
        markups.cloud(ctx, "P-101", {
          id: "mk-cloud",
          min: { x: 260, y: 180 },
          max: { x: 340, y: 240 },
          note: "Revision cloud 1",
        });
        markups.highlight(ctx, "P-101", {
          id: "mk-hi",
          from: { x: 120, y: 120 },
          to: { x: 200, y: 120 },
          note: "Verified note",
        });
        markups.comment(ctx, "P-101", {
          id: "mk-comment",
          at: { x: 360, y: 260 },
          text: "Confirm schedule tag matches plan",
        });
        markups.attachRevision(ctx, calloutId, {
          summary: "Offset element 12 in. north to restore clearance",
          label: "Offset element for clearance",
          scriptSource: "import { defineScript } from '@permitzip/bim-script'; export default defineScript({ kind: 'edit', reads: { kinds: ['part'] }, parameters: {}, run() {} });",
          targetElementIds: ["eq-1"],
          proposedBy: "Review Agent",
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "ws6-markups-1",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.batches).toHaveLength(1);

    const applied = runCmd(model, out.batches[0]!);
    const items = documentIndex(applied).markupsBySheet.get("sheet-1") ?? [];
    expect(items).toHaveLength(5);

    const byId = new Map(items.map((i) => [i.id as string, i]));
    expect(byId.get("mk-callout")?.markup?.markupKind).toBe("callout");
    expect(byId.get("mk-callout")?.markup?.note).toBe("Verify clearance to column");
    expect(byId.get("mk-callout")?.markup?.revisionStatus).toBe("proposed");
    expect(byId.get("mk-callout")?.markup?.revision?.summary).toContain("Offset element 12 in. north");
    expect(byId.get("mk-arrow")?.markup?.markupKind).toBe("arrow");
    expect(byId.get("mk-arrow")?.points.length).toBeGreaterThanOrEqual(5);
    expect(byId.get("mk-cloud")?.markup?.markupKind).toBe("cloud");
    expect(byId.get("mk-cloud")?.points.length).toBeGreaterThanOrEqual(16);
    expect(byId.get("mk-cloud")?.points.length).toBeLessThanOrEqual(500);
    expect(byId.get("mk-hi")?.markup?.markupKind).toBe("highlight");
    expect(byId.get("mk-hi")?.markup?.tool).toBe("highlighter");
    expect(byId.get("mk-comment")?.markup?.markupKind).toBe("comment");
    expect(byId.get("mk-comment")?.markup?.note).toBe("Confirm schedule tag matches plan");

    // Verify markups.list surfaces markupKind, revision, and revisionStatus, and setRevisionStatus updates lifecycle
    const step2 = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport", "view", "drawing_item"] },
      parameters: {},
      run(ctx) {
        ctx.label("Accept executable markup revision");
        const listed = markups.list(ctx, "P-101");
        ctx.report("listed", listed);
        markups.setRevisionStatus(ctx, "mk-callout", "accepted", {
          appliedAtRevision: 2,
          markAddressed: true,
          addressedNote: "Accepted and applied in rev 2",
        });
      },
    });
    const out2 = await runScript(step2, {
      slice: sliceModel(applied, step2.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "ws6-markups-2",
    });
    expect(out2.kind).toBe("edits");
    if (out2.kind !== "edits") return;
    const listed = out2.report?.find((r) => r.label === "listed")?.value as Array<{
      id: string;
      markupKind?: string;
      revisionStatus?: string;
      revision?: { summary: string };
    }>;
    const listedCallout = listed.find((i) => i.id === "mk-callout");
    expect(listedCallout?.markupKind).toBe("callout");
    expect(listedCallout?.revisionStatus).toBe("proposed");
    expect(listedCallout?.revision?.summary).toContain("Offset element");

    const applied2 = runCmd(applied, out2.batches[0]!);
    const updatedCallout = (documentIndex(applied2).markupsBySheet.get("sheet-1") ?? []).find((i) => i.id === "mk-callout");
    expect(updatedCallout?.markup?.revisionStatus).toBe("accepted");
    expect(updatedCallout?.markup?.revision?.appliedAtRevision).toBe(2);
    expect(updatedCallout?.markup?.status).toBe("addressed");
  });

  it.each(["markup kind", "revision status", "proposed revisions", "revision summary", "list markups"])(
    "finds the sheet review reader for %s among the first three results",
    (query) => {
      expect(searchReference(query, 3).map((hit) => hit.name)).toContain("markups.list");
    },
  );

  it("lets a typed review script read the kind and optional revision of each markup", () => {
    const source = `
      import { markups, type ScriptContext } from "@permitzip/bim-script";
      declare const ctx: ScriptContext;
      for (const mark of markups.list(ctx, "P-101")) {
        const kind: "stroke" | "callout" | "arrow" | "cloud" | "highlight" | "comment" | undefined = mark.markupKind;
        const state: "proposed" | "accepted" | "dismissed" | undefined = mark.revisionStatus;
        const summary: string | undefined = mark.revision?.summary;
        // @ts-expect-error A comment can have no proposed change.
        const required: string = mark.revision.summary;
      }
    `;
    expect(typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/ex/review.ts", source]]))).toEqual([]);
  });
});
