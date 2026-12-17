/**
 * @jest-environment node
 *
 * #1335: `discard_branch_changes` takes elements back to Main's version at
 * the branch's start. Created → removed, deleted → back with the original
 * id, edited → Main's record; links and connections come back consistent or
 * the command refuses, naming why. The base is the server's (`branchBase`):
 * on Main there is none, so it is refused.
 */
import "@permitzip/bim-pack-mechanical";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DISCARD_ON_MAIN, canonicalJson, commandSchema, connectionsAt, executeCommand, planCommit, type BimElement, type BranchBase, type Changeset, type Command, type ModelState, withUpgradePolicy } from "../src";

function run(model: ModelState, command: unknown): ModelState {
  // As a current model server decides it (every gated record shape is read).
  const r = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command) as Command));
  if (!r.ok) throw new Error(r.error.message);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

/** What the server hands in: Main at the base, for the ids asked. */
function baseOf(main: ModelState, ids: readonly string[]): BranchBase {
  const set = new Set(ids);
  return {
    revision: main.revision,
    elements: Object.fromEntries(ids.map((id) => [id, main.elements[id] ?? null])),
    connections: main.connections.filter((c) => set.has(c.a.elementId) || set.has(c.b.elementId)),
  };
}

function discard(branch: ModelState, main: ModelState, ids: string[], withBase = true) {
  const command = commandSchema.parse({ type: "discard_branch_changes", ids, reason: "Design reversed" }) as Command;
  return executeCommand(branch, command, withBase ? { branchBase: baseOf(main, ids) } : {});
}

const content = (el: BimElement | undefined) => (el ? canonicalJson({ ...el, version: 0, authoredRev: {} }) : null);

describe("discard_branch_changes (#1335)", () => {
  const main = createDemoModel();

  it("takes an edited element back to Main's record", () => {
    const branch = run(main, { type: "set_terminal_cfm", terminalId: "sd-1", cfm: 455 });
    expect(content(branch.elements["sd-1"])).not.toBe(content(main.elements["sd-1"]));
    const r = discard(branch, main, ["sd-1"]);
    if (!r.ok) throw new Error(r.error.message);
    expect(content(r.model.elements["sd-1"])).toBe(content(main.elements["sd-1"]));
    expect(r.summary?.join(" ")).toMatch(/Discarded this branch's changes to 1 element .*Design reversed/);
  });

  it("puts a deleted element back with its original id and its connections", () => {
    const branch = run(main, { type: "delete_elements", ids: ["sd-2"], policy: "disconnect" });
    expect(branch.elements["sd-2"]).toBeUndefined();
    const lost = main.connections.filter((c) => c.a.elementId === "sd-2" || c.b.elementId === "sd-2");
    expect(lost.length).toBeGreaterThan(0);
    const r = discard(branch, main, ["sd-2"]);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.model.elements["sd-2"]?.id).toBe("sd-2");
    expect(content(r.model.elements["sd-2"])).toBe(content(main.elements["sd-2"]));
    for (const c of lost) expect(r.model.connections).toContainEqual(c);
    expect(r.addedConnections.map((c) => c.id).sort()).toEqual(lost.map((c) => c.id).sort());
  });

  it("restores a connection-only change even if the selected record did not change", () => {
    const remaining = main.connections.filter((c) => c.a.elementId !== "sd-2" && c.b.elementId !== "sd-2");
    expect(remaining.length).toBeLessThan(main.connections.length);
    const r = discard({ ...main, connections: remaining }, main, ["sd-2"]);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.model.connections).toHaveLength(main.connections.length);
    expect(r.model.connections).toEqual(expect.arrayContaining(main.connections));
  });

  it("restores a reconnected joint under its original id", () => {
    const connections = main.connections.map((c) => c.a.elementId === "sd-2" || c.b.elementId === "sd-2" ? { ...c, a: c.b, b: c.a } : c);
    const r = discard({ ...main, connections }, main, ["sd-2"]);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.model.connections).toHaveLength(main.connections.length);
    expect(r.model.connections).toEqual(expect.arrayContaining(main.connections));
  });

  it("removes an element the branch created", () => {
    const branch = run(main, { type: "create_level", levelId: "lvl-branch-only", name: "Branch only", elevationMm: 6000 });
    const r = discard(branch, main, ["lvl-branch-only"]);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.model.elements["lvl-branch-only"]).toBeUndefined();
    expect(r.removedIds).toContain("lvl-branch-only");
  });

  it("is refused on Main, where no branch base is supplied", () => {
    const r = discard(main, main, ["sd-1"], false);
    expect(r.ok ? "" : r.error.message).toBe(DISCARD_ON_MAIN);
  });

  it("is refused for an id that is on neither the branch nor Main, and when nothing differs", () => {
    const r = discard(main, main, ["no-such-element"]);
    expect(r.ok ? "" : r.error.message).toMatch(/no-such-element exists neither on this branch nor on Main/);
    const same = discard(main, main, ["sd-1"]);
    expect(same.ok ? "" : same.error.message).toMatch(/already as on Main at the branch's start/);
  });

  it("respects locks", () => {
    const edited = run(main, { type: "set_terminal_cfm", terminalId: "sd-1", cfm: 455 });
    const locked = run(edited, { type: "set_element_locks", ids: ["sd-1"], locked: true });
    const r = discard(locked, main, ["sd-1"]);
    expect(r.ok ? "" : r.error.code).toBe("locked");
  });

  it("refuses, naming why, when a connection can't be put back", () => {
    const gone = run(main, { type: "delete_elements", ids: ["sd-2", "seg-run-2"], policy: "disconnect" });
    const r = discard(gone, main, ["sd-2"]);
    expect(r.ok ? "" : r.error.message).toMatch(/joins .*seg-run-2.* isn't on this branch|seg-run-2 isn't on this branch/);
    // Both together come back.
    const both = discard(gone, main, ["sd-2", "seg-run-2"]);
    if (!both.ok) throw new Error(both.error.message);
    expect(both.model.elements["seg-run-2"]?.id).toBe("seg-run-2");
  });

  it("is never a batch step", () => {
    const r = executeCommand(main, commandSchema.parse({ type: "batch_edits", commands: [{ type: "discard_branch_changes", ids: ["sd-1"] }] }) as Command);
    expect(r.ok ? "" : r.error.message).toMatch(/discards branch changes; send that on its own/);
  });

  it("goes through planCommit with the server's base, as the model server lands it", () => {
    const branch = run(main, { type: "set_terminal_cfm", terminalId: "sd-1", cfm: 455 });
    const request = { idempotencyKey: "discard-1335-plan", baseRevision: branch.revision, actor: { id: "pat", name: "Pat", kind: "human" as const }, command: commandSchema.parse({ type: "discard_branch_changes", ids: ["sd-1"] }) };
    const d = planCommit(branch, [], request, () => "2026-12-17T00:00:00.000Z", [], { branchBase: baseOf(main, ["sd-1"]) });
    if (!d.ok) throw new Error(d.error.message);
    expect(content(d.model.elements["sd-1"])).toBe(content(main.elements["sd-1"]));
    expect(planCommit(branch, [], { ...request, idempotencyKey: "discard-1335-main" }).ok).toBe(false);
  });
});

describe("discard_branch_changes re-attaches runs to the parts they were connected to (#1335)", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("restores a deleted segment and links its part back", () => {
    const showcase = createShowcaseDemoModel("discard-1335-links");
    // Showcase keeps strict provenance; this test is about links, not determinations.
    const main = { ...showcase, settings: { ...showcase.settings, strictProvenance: false } };
    // A run segment whose end links to a part that links back.
    const pair = Object.values(main.elements).flatMap((el) => {
      if (el.kind !== "run_segment") return [];
      const links = (el as unknown as { links: Record<string, { elementId: string; port: string } | undefined> }).links;
      return (["start", "end"] as const).flatMap((end) => {
        const to = links[end];
        const part = to ? main.elements[to.elementId] : undefined;
        const back = part?.kind === "part" ? (part as unknown as { links?: Record<string, { elementId: string; port: string }> }).links?.[to!.port] : undefined;
        return back?.elementId === el.id && back.port === end ? [{ seg: el.id, end, part: part!.id, connector: to!.port }] : [];
      });
    })[0];
    if (!pair) throw new Error("Showcase has no part linked to a run segment");
    const branch = run(main, { type: "delete_elements", ids: [pair.seg], policy: "disconnect" });
    const partOnBranch = branch.elements[pair.part] as unknown as { links?: Record<string, unknown> };
    expect(partOnBranch.links?.[pair.connector]).toBeUndefined();
    const r = discard(branch, main, [pair.seg]);
    if (!r.ok) throw new Error(r.error.message);
    const restored = r.model.elements[pair.seg] as unknown as { links: Record<string, { elementId: string; port: string }> };
    expect(restored.links[pair.end]).toEqual({ elementId: pair.part, port: pair.connector });
    const part = r.model.elements[pair.part] as unknown as { links: Record<string, { elementId: string; port: string }> };
    expect(part.links[pair.connector]).toEqual({ elementId: pair.seg, port: pair.end });
  }, 120_000);
});

describe("connectionsAt (#1335)", () => {
  it("walks changesets back to the connections at a revision", () => {
    const main = createDemoModel();
    const sd2 = main.connections.filter((c) => c.a.elementId === "sd-2" || c.b.elementId === "sd-2");
    const r = executeCommand(main, commandSchema.parse({ type: "delete_elements", ids: ["sd-2"], policy: "disconnect" }) as Command);
    if (!r.ok) throw new Error(r.error.message);
    const after = { ...r.model, revision: 1 as ModelState["revision"] };
    const cs = { revision: 1, removedConnections: r.removedConnections, addedConnections: r.addedConnections, elements: [], removedIds: r.removedIds } as unknown as Changeset;
    expect(connectionsAt(after, 0, [cs], ["sd-2" as never])).toEqual([...sd2].sort((a, b) => (a.id < b.id ? -1 : 1)));
    expect(connectionsAt(after, 1, [], ["sd-2" as never])).toEqual([]);
  });
});
