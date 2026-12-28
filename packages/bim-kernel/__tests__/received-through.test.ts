/**
 * @jest-environment node
 *
 * What a branch received from X through A. Synthetic changesets, so each case
 * controls exactly what a landing recorded: older ones without a start, an
 * undone one, and connections.
 */
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { asElementId, receivedThrough, sinceLandings, type BimElement, type CarryingLine, type Changeset, type Connection } from "@permitzip/bim-kernel";

const X = "site-1~x", A = "site-1~a";
const start = { baseRevision: 10 };
const id = asElementId;
const el = (eid: string, mark: string): BimElement => ({ id: eid, kind: "part", version: 1, authoredRev: {}, typeId: "pt", values: {}, mark }) as unknown as BimElement;
const cs = (revision: number, over: object): Changeset => ({ revision, committedAt: "2026-11-01T06:00:00Z", command: { type: "set_parameters" }, elements: [], ...over }) as unknown as Changeset;
const landing = (revision: number, from: string, sourceRevision: number, over: object, sourceFork: object | null = start) =>
  cs(revision, { command: { type: "merge_branch_part", branchModelId: from, discipline: "branch", label: "Merge", sourceRevision, ...(sourceFork ? { sourceFork } : {}) }, ...over });
const undo = (revision: number, undone: number, over: object) => cs(revision, { command: { type: "undo", revision: undone }, ...over });
const joint = (cid: string) => ({ id: cid, a: { elementId: "p1", connectorId: "a" }, b: { elementId: "p2", connectorId: "b" } }) as unknown as Connection;

function received(source: Changeset[], target: Changeset[], a: Changeset[] | null, now: { source?: BimElement; target?: BimElement } = { target: el("p1", "1") }) {
  const lines = new Map<string, CarryingLine | null>([[A, a && { start, head: a.at(-1)?.revision ?? 10, sharedRevision: 10, changes: a }]]);
  return receivedThrough({
    source: { modelId: X, start, head: 20, from: 10, base: () => null, changes: source, now: () => now.source ?? null },
    target: { sharedRevision: 10, after: 10, changes: target, now: () => now.target ?? null },
    lines,
  });
}

const made = cs(11, { elements: [el("p1", "1")] });
const gone = cs(12, { removedIds: ["p1"] });
const intoA = landing(11, X, 11, { elements: [el("p1", "1")] });

it("asks for the branch in between before it says anything", () => {
  const out = receivedThrough({
    source: { modelId: X, start, head: 20, from: 10, base: () => null, changes: [made, gone], now: () => null },
    target: { sharedRevision: 10, after: 10, changes: [landing(11, A, 11, { elements: [el("p1", "1")] })], now: () => el("p1", "1") },
    lines: new Map(),
  });
  expect(out).toMatchObject({ missing: [A] });
  expect(out.records.size).toBe(0);
});

it("a landing that doesn't say where the branch started counts only for a record exactly as the branch still holds it", () => {
  const older = (mark: string) => received([made, gone], [landing(11, A, 11, { elements: [el("p1", mark)] }, null)], [intoA], { target: el("p1", mark) });
  expect(older("1").records.get(id("p1"))).toMatchObject({ mark: "1" });
  // Main merged its own change into it as it landed: that landing alone proves nothing.
  expect(older("2").records.size).toBe(0);
});

it("a landing from a branch that started somewhere else then, or can't be read now, proves nothing", () => {
  const moved = landing(11, A, 11, { elements: [el("p1", "1")] }, { baseRevision: 7 });
  expect(received([made, gone], [moved], [intoA]).records.size).toBe(0);
  expect(received([made, gone], [landing(11, A, 11, { elements: [el("p1", "1")] })], null)).toMatchObject({ missing: [] });
  expect(received([made, gone], [landing(11, A, 11, { elements: [el("p1", "1")] })], null).records.size).toBe(0);
});

describe("a landing without a start, numbered before the branch moved, proves nothing even where that revision now holds the same", () => {
  /** The branch now starts at Rev 13 of B's line. B's own work there: p1 made, then deleted, all before the landing. */
  const others = [cs(11, { elements: [el("p1", "1")] }), cs(12, { removedIds: ["p1"] }), cs(13, { elements: [el("p2", "1")] })];
  const moved = { baseRevision: 13, parentBranchId: "b" };
  const target = (revision: number, from: string) => ({ sharedRevision: 10, after: 10, changes: [landing(11, from, revision, { removedIds: ["p1"] }, null)], now: () => null });
  const again = cs(14, { elements: [el("p1", "2")] });

  it.each([["below its start", 12], ["at its start", 13]])("%s, from X itself, which made the record again since", (_, revision) => {
    const out = receivedThrough({
      source: { modelId: X, start: moved, head: 14, from: 10, base: () => null, changes: [...others, again], now: () => el("p1", "2") },
      target: target(revision, X),
      lines: new Map(),
    });
    expect(out.records.size).toBe(0);
  });

  it.each([["below its start", 12, [again]], ["at its start", 13, [again]], ["above its head, with nothing of its own left", 15, []]])("%s, from the branch in between", (_, revision, own) => {
    const source = { modelId: X, start: { baseRevision: 13, parentBranchId: "b" }, head: 14, from: 10, base: () => null, changes: [...others, again], now: () => el("p1", "2") };
    const line: CarryingLine = { start: moved, head: 13 + own.length, sharedRevision: 13, changes: own };
    expect(receivedThrough({ source, target: target(revision, A), lines: new Map([[A, line]]) }).records.size).toBe(0);
  });
});

it("an undone landing counts for nothing, on the target or on the branch in between", () => {
  const intoB = landing(11, A, 11, { elements: [el("p1", "1")] });
  expect(received([made, gone], [intoB], [intoA]).records.size).toBe(1);
  expect(received([made, gone], [intoB, undo(12, 11, { removedIds: ["p1"] })], [intoA]).records.size).toBe(0);
  const late = landing(11, A, 12, { elements: [el("p1", "1")] });
  expect(received([made, gone], [late], [intoA, undo(12, 11, { removedIds: ["p1"] })]).records.size).toBe(0);
  // Undone on the branch only after it was passed on: the target did receive it.
  expect(received([made, gone], [intoB], [intoA, undo(12, 11, { removedIds: ["p1"] })]).records.size).toBe(1);
});

it("a record the source had not changed again is settled", () => {
  const intoB = landing(11, A, 11, { elements: [el("p1", "2")] });
  expect([...received([made], [intoB], [intoA], { source: el("p1", "1"), target: el("p1", "2") }).settled]).toEqual(["p1"]);
  expect(received([made, gone], [intoB], [intoA]).settled.size).toBe(0);
});

it("a connection the source cut after the target received it is known to both", () => {
  const joined = cs(11, { addedConnections: [joint("c1")] });
  const cut = cs(12, { removedConnections: [joint("c1")] });
  const landed = (revision: number, from: string) => landing(revision, from, 11, { addedConnections: [joint("c1")] });
  expect(received([joined, cut], [landed(11, A)], [landed(11, X)]).connections).toEqual({ added: [joint("c1")], removed: [] });
  // Both still hold it: nothing to work out, so no branch is read.
  expect(received([joined], [landed(11, A)], [landed(11, X)]).connections).toEqual({ added: [], removed: [] });
});

it("a landing that left a connection otherwise than the branch held it says nothing about that connection", () => {
  // X joined them, A took that along, and A's landing on B has them apart. B joined them again on its own; X cut them.
  const joined = cs(11, { addedConnections: [joint("c1")] });
  const cut = cs(12, { removedConnections: [joint("c1")] });
  const target = (landed: object) => [landing(11, A, 11, landed, null), cs(12, { addedConnections: [joint("c1")] })];
  const intoA = [landing(11, X, 11, { addedConnections: [joint("c1")] })];
  expect(received([joined, cut], target({ removedConnections: [joint("c1")] }), intoA).connections).toEqual({ added: [], removed: [] });
  expect(received([joined, cut], target({ addedConnections: [joint("c1")] }), intoA).connections).toEqual({ added: [joint("c1")], removed: [] });
});

it("the branch's own landings decide what they touched, and what came through another branch decides the rest", () => {
  const start = createDemoModel("m").settings;
  const own = landing(11, X, 11, { elements: [el("p1", "1")], addedConnections: [joint("c1")], before: { p1: null } }, null);
  const through = landing(12, A, 11, { elements: [el("p1", "1"), el("p2", "1")], addedConnections: [joint("c1"), joint("c2")], before: { p1: null, p2: null } }, null);
  const mine = [cs(11, { elements: [el("p1", "1"), el("p2", "1")], addedConnections: [joint("c1"), joint("c2")] }), cs(12, { removedIds: ["p1", "p2"], removedConnections: [joint("c1"), joint("c2")] })];
  const both = { added: [joint("c1"), joint("c2")], removed: [] };
  const since = sinceLandings({
    branchModelId: X, baseRevision: 10, base: () => null, baseSettings: start, branchChanges: mine, targetChanges: [own, through],
    connections: { branch: { added: [], removed: [] }, main: both },
    received: { records: new Map([[id("p1"), el("p1", "9")], [id("p2"), el("p2", "1")]]), revisions: new Map([[id("p1"), 11], [id("p2"), 11]]), connectionRevisions: new Map([["c1", 11], ["c2", 11]]), settled: new Set([id("p1"), id("p2")]), connections: both, missing: [] },
  });
  expect(since.base(id("p1"))).toMatchObject({ mark: "1" });
  expect(since.base(id("p2"))).toMatchObject({ mark: "1" });
  expect([since.landedAt(id("p1")), since.landedAt(id("p2"))]).toEqual([11, 11]);
  expect([...since.settled]).toEqual(["p2"]);
  // Main had both from the branch, so the branch cut each once, and Main made neither.
  expect(since.connections.main).toEqual({ added: [], removed: [] });
  expect(since.connections.branch.removed.map((c) => c.id).sort()).toEqual(["c1", "c2"]);
});
