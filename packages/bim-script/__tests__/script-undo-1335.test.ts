/**
 * @jest-environment node
 *
 * #1335: a script undoes its own saved revision. `reads: { undo }` gives the
 * run the branch history the host read; the kernel's own undo rules decide
 * it (own revisions only, refused when anyone changed the same elements
 * since, restored with their original ids). The result is one `undo` step.
 */
import { DEFAULT_SETTINGS, commandSchema, planCommit, type Changeset, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { UNDO_ALONE, branches, defineScript, parseScriptOutput, runScript, sliceModel, type ScriptUndoHistory } from "../src/index";

const agent = { id: "agent:pat:run-1", name: "Agent", kind: "agent" as const };
const pat = { id: "pat", name: "Pat", kind: "human" as const };
let seq = 0;

function commit(head: ModelState, actor: typeof agent | typeof pat, command: unknown, history: readonly Changeset[] = []): { model: ModelState; changeset: Changeset } {
  seq += 1;
  const d = planCommit(head, [], { idempotencyKey: `undo-1335-${seq}`, baseRevision: head.revision, actor, command: commandSchema.parse(command) }, () => "2026-12-17T00:00:00.000Z", history);
  if (!d.ok) throw new Error(d.error.message);
  return { model: d.model, changeset: d.changeset };
}

const empty: ModelState = { modelId: "undo-1335", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

/** Rev 1: Pat adds a level. Rev 2: the agent deletes it. Rev 3: the agent adds another. Rev 4: Pat renames that one. */
function story() {
  const r1 = commit(empty, pat, { type: "create_level", levelId: "lvl-pat", name: "Pat's level", elevationMm: 0 });
  const r2 = commit(r1.model, agent, { type: "delete_elements", ids: ["lvl-pat"], policy: "refuse" });
  const r3 = commit(r2.model, agent, { type: "create_level", levelId: "lvl-agent", name: "Agent level", elevationMm: 3000 });
  const r4 = commit(r3.model, pat, { type: "update_level", levelId: "lvl-agent", name: "Renamed by Pat" });
  return { head: r4.model, history: [r1.changeset, r2.changeset, r3.changeset, r4.changeset] };
}

function undoScript(revision: number, declared: number | null = revision, extra?: (ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) => void) {
  return defineScript({
    kind: "layout",
    reads: declared === null ? {} : { undo: declared },
    parameters: {},
    run(ctx) {
      ctx.edit({ type: "undo", revision });
      extra?.(ctx);
      ctx.label(`Undo Rev ${revision}`);
    },
  });
}

async function run(def: ReturnType<typeof undoScript>, head: ModelState, undo: ScriptUndoHistory | undefined) {
  const slice = sliceModel(head, def.manifest.reads, [], [], {}, undo ? { undo } : {});
  return runScript(def, { slice, values: {}, scriptHash: "sha256:undo-1335" });
}

describe("script undo of your own saved revision (#1335)", () => {
  it("previews the undo as one step and restores the deleted level with its original id", async () => {
    const { head, history } = story();
    expect(head.elements["lvl-pat"]).toBeUndefined();
    const def = undoScript(2);
    const out = await run(def, head, { actorId: agent.id, history: history.filter((cs) => cs.revision >= 2) });
    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
    expect(out.steps).toBe(1);
    expect(out.batches).toHaveLength(1);
    expect(out.batches[0]!.commands).toEqual([{ type: "undo", revision: 2 }]);
    expect(out.label).toBe("Undo Rev 2");
    // The output checks as the server checks it.
    expect(() => parseScriptOutput(JSON.parse(JSON.stringify(out)))).not.toThrow();
    // The server lands the same command on its own history: the level returns with its id.
    const landed = commit(head, agent, { type: "undo", revision: 2 }, history);
    expect(landed.model.elements["lvl-pat"]).toMatchObject({ id: "lvl-pat", kind: "level", name: "Pat's level" });
  });

  it("reinstates the original revision after undoing an undo", async () => {
    const { head, history } = story();
    const undo = commit(head, agent, { type: "undo", revision: 2 }, history);
    const afterUndo = [...history, undo.changeset];
    const redo = commit(undo.model, agent, { type: "undo", revision: undo.changeset.revision }, afterUndo);
    const def = defineScript({
      kind: "layout",
      reads: { undo: true },
      parameters: {},
      run(ctx) {
        ctx.report("undone", branches.ownRevisions(ctx).filter((r) => r.undone).map((r) => r.revision));
      },
    });
    const first = await run(def, undo.model, { actorId: agent.id, history: afterUndo });
    expect(first.report?.[0]?.value).toEqual([2]);
    const second = await run(def, redo.model, { actorId: agent.id, history: [...afterUndo, redo.changeset] });
    expect(second.report?.[0]?.value).toEqual([undo.changeset.revision]);
  });

  it("the slice holds every element the read history touched, so the undo sees what stands now", () => {
    const { head, history } = story();
    const slice = sliceModel(head, { undo: 3 }, [], [], {}, { undo: { actorId: agent.id, history: history.filter((cs) => cs.revision >= 3) } });
    expect(Object.keys(slice.elements)).toContain("lvl-agent");
    expect(slice.undo && "history" in slice.undo ? slice.undo.history.map((cs) => cs.revision) : []).toEqual([3, 4]);
  });

  it("refuses another person's revision with the kernel's words", async () => {
    const { head, history } = story();
    await expect(run(undoScript(1), head, { actorId: agent.id, history })).rejects.toThrow(/Step 1 \(undo\) was refused: You can only undo your own changes; Pat made revision 1/);
  });

  it("refuses when someone changed the same elements since", async () => {
    const { head, history } = story();
    await expect(run(undoScript(3), head, { actorId: agent.id, history: history.filter((cs) => cs.revision >= 3) }))
      .rejects.toThrow(/Pat changed this since \(revision 4\); undo would overwrite their work/);
  });

  it("asks for reads.undo when the script didn't declare the history it needs", async () => {
    const { head } = story();
    await expect(run(undoScript(2, null), head, undefined)).rejects.toThrow(/declare reads: \{ undo: 2 \}/);
    // Declared from a later revision than the one undone: the history wouldn't reach it.
    await expect(run(undoScript(2, 3), head, undefined)).rejects.toThrow(/declare reads: \{ undo: 2 \}/);
  });

  it("says why when the host couldn't read the history", async () => {
    const { head } = story();
    await expect(run(undoScript(2), head, { refused: "Revision 2 is older than the history this branch keeps, so it can't be undone here." }))
      .rejects.toThrow(/Step 1 \(undo\) was refused: Revision 2 is older than the history this branch keeps/);
    await expect(run(undoScript(2), head, undefined)).rejects.toThrow(/this host didn't read the branch's history/);
  });

  it("keeps an undo alone: no other edit before or after it", async () => {
    const { head, history } = story();
    const undo: ScriptUndoHistory = { actorId: agent.id, history: history.filter((cs) => cs.revision >= 2) };
    const after = undoScript(2, 2, (ctx) => ctx.edit({ type: "create_level", levelId: "lvl-more", name: "More", elevationMm: 6000 }));
    await expect(run(after, head, undo)).rejects.toThrow(UNDO_ALONE);
    const before = defineScript({
      kind: "layout",
      reads: { undo: 2 },
      parameters: {},
      run(ctx) {
        ctx.edit({ type: "create_level", levelId: "lvl-more", name: "More", elevationMm: 6000 });
        ctx.edit({ type: "undo", revision: 2 });
      },
    });
    await expect(run(before, head, undo)).rejects.toThrow(`Step 2 (undo): ${UNDO_ALONE}`);
  });

  it("strips internal notes from the history a slice carries unless the host allows them", () => {
    const { head, history } = story();
    const showcase = createShowcaseDemoModel("undo-1335-notes");
    const noted = Object.values(showcase.elements).find((el) => JSON.stringify(el).includes("privateNote"));
    if (!noted) throw new Error("Showcase has no record with an internal note");
    const withNote: Changeset = {
      ...history[0]!,
      elements: [noted],
      before: { [noted.id]: noted },
      privateNoteOrigin: { accountId: "authority-only", ids: [noted.id] },
      command: commandSchema.parse({
        type: "batch_edits",
        label: "Update requirement",
        commands: [{ type: "set_requirement_state", requirementId: "demo", status: "verified", by: "Pat", privateNote: "internal command details" }],
      }),
      authored: [{
        elementId: noted.id,
        field: "record",
        value: JSON.stringify({ publicNote: "public basis", privateNotes: [{ partyId: "firm", text: "internal record details" }] }),
      }],
    };
    const stripped = sliceModel(head, { undo: 1 }, [], [], {}, { undo: { actorId: agent.id, history: [withNote] } });
    expect(JSON.stringify(stripped.undo)).not.toMatch(/privateNote|internal command details|internal record details|authority-only/);
    expect(JSON.stringify(stripped.undo)).toContain("public basis");
    const privileged = { includePrivateNotes: true, undo: { actorId: agent.id, history: [withNote] } };
    const shared = sliceModel(head, { undo: 1, sharedOnly: true }, [], [], {}, privileged);
    expect(shared.undo).toEqual(stripped.undo);
    const allowed = sliceModel(head, { undo: 1 }, [], [], {}, privileged);
    expect(JSON.stringify(allowed.undo)).toContain("internal command details");
    expect(JSON.stringify(allowed.undo)).toContain("internal record details");
    expect(JSON.stringify(allowed.undo)).not.toMatch(/privateNoteOrigin|authority-only/);
  });
});
