/**
 * @jest-environment node
 *
 * #963: where a branch and Main last agreed once some of the branch's parts
 * landed. Synthetic changesets, so each case controls exactly what a landing
 * wrote, recomputed or cut on Main.
 */
import { asElementId, sinceLandings, threeWayMerge, type BimElement, type Changeset, type Connection, type ConnectionChanges, type ElementId, type ModelSettings } from "@permitzip/bim-kernel";
import { netConnectionChanges } from "@permitzip/bim-kernel/lineages";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";

const BRANCH = "site-1~b";
const BASE = 10;
const id = asElementId;
const settings: ModelSettings = createDemoModel("site-1").settings;
const none: ConnectionChanges = { added: [], removed: [] };

type Rec = Record<string, unknown>;
const el = (eid: string, extra: Rec = {}, version = 1): BimElement => ({ id: eid, kind: "part", version, authoredRev: {}, typeId: "pt", values: {}, ...extra }) as unknown as BimElement;

function cs(revision: number, over: Partial<Omit<Changeset, "revision">>): Changeset {
  return { revision, committedAt: `2026-11-01T06:00:${String(revision).padStart(2, "0")}Z`, command: { type: "set_parameters" }, elements: [], ...over } as unknown as Changeset;
}
const landing = (revision: number, sourceRevision: number | undefined, over: Partial<Changeset>) =>
  cs(revision, { command: { type: "merge_branch_part", branchModelId: BRANCH, discipline: "a", label: "Merge", ...(sourceRevision === undefined ? {} : { sourceRevision }) } as Changeset["command"], ...over });

function since(base: Record<string, BimElement>, targetChanges: Changeset[], branchChanges: Changeset[]) {
  return sinceLandings({
    branchModelId: BRANCH, baseRevision: BASE, base: (eid) => base[eid] ?? null, baseSettings: settings, targetChanges, branchChanges,
    connections: { branch: netConnectionChanges(branchChanges, BASE, 99), main: netConnectionChanges(targetChanges, BASE, 99) },
  });
}

/** The merge of `eid` as it stands: Main's and the branch's newest records against where they last agreed. */
function merged(eid: string, base: Record<string, BimElement>, targetChanges: Changeset[], branchChanges: Changeset[]) {
  const newest = (changes: Changeset[]) => (x: ElementId) => {
    for (const c of [...changes].reverse()) {
      const hit = c.elements.find((e) => e.id === x);
      if (hit) return hit;
      if (c.removedIds?.includes(x)) return null;
    }
    return base[x] ?? null;
  };
  return threeWayMerge(since(base, targetChanges, branchChanges).base, newest(targetChanges), newest(branchChanges), [id(eid)], [id(eid)]);
}

describe("where a branch and Main last agreed after a landing (#963)", () => {
  it("changes nothing when no part of this branch landed", () => {
    const base = { x: el("x") };
    const other = landing(11, 12, { elements: [el("x", { mark: "M" })] });
    const elsewhere = { ...other, command: { ...other.command, branchModelId: "site-1~c" } } as Changeset;
    const out = since(base, [elsewhere], [cs(11, { elements: [el("x", { mark: "M" })] })]);
    expect(out.base(id("x"))).toBe(base.x);
    expect(out.settings).toBe(settings);
    expect(out.landedAt(id("x"))).toBeUndefined();
  });

  it("a record another part's landing only recomputed still counts as the branch's waiting change", () => {
    const base = { w: el("w", { mark: "W1", length: 5 }) };
    const branch = [cs(11, { elements: [el("w", { mark: "W2", length: 5 }, 2)] })];
    const main = [landing(11, 11, { elements: [el("w", { mark: "W1", length: 6 }, 2)] })];
    const out = since(base, main, branch);
    expect(out.base(id("w"))).toMatchObject({ mark: "W1", length: 5 });
    expect(out.landedAt(id("w"))).toBeUndefined();
    expect(merged("w", base, main, branch).writes).toMatchObject([{ elementId: "w", record: { mark: "W2", length: 6 } }]);
  });

  it("follows each landing in turn, and only for the records it carried", () => {
    const base = { x: el("x", { mark: "1" }), y: el("y", { mark: "1" }) };
    const branch = [cs(11, { elements: [el("x", { mark: "2" }), el("y", { mark: "2" })] }), cs(12, { elements: [el("x", { mark: "3" })] }), cs(13, { elements: [el("x", { mark: "4" }), el("y", { mark: "4" })] })];
    const main = [landing(11, 11, { elements: [el("x", { mark: "2" })] }), landing(12, 12, { elements: [el("x", { mark: "3" })] })];
    const out = since(base, main, branch);
    expect(out.base(id("x"))).toMatchObject({ mark: "3" });
    expect(out.landedAt(id("x"))).toBe(12);
    expect(out.base(id("y"))).toMatchObject({ mark: "1" });
    expect(merged("x", base, main, branch)).toMatchObject({ writes: [{ record: { mark: "4" } }], conflicts: [] });
  });

  it("values merged from both sides agree one by one", () => {
    const base = { x: el("x", { values: { a: 1, b: 1 }, links: { in: { elementId: "p", port: "o" } } }) };
    const branch = [
      cs(11, { elements: [el("x", { values: { a: 1, b: 2 }, links: { in: { elementId: "p", port: "o" }, out: { elementId: "q", port: "i" } } })] }),
      cs(12, { elements: [el("x", { values: { a: 1, b: 3 }, links: { in: { elementId: "p", port: "o" } } })] }),
    ];
    // Main had set `a` itself; the landing combined both.
    const main = [cs(11, { elements: [el("x", { values: { a: 9, b: 1 }, links: { in: { elementId: "p", port: "o" } } })] }), landing(12, 11, { elements: [el("x", { values: { a: 9, b: 2 }, links: { in: { elementId: "p", port: "o" }, out: { elementId: "q", port: "i" } } })] })];
    const out = merged("x", base, main, branch);
    expect(out.conflicts).toEqual([]);
    expect(out.writes).toMatchObject([{ record: { values: { a: 9, b: 3 }, links: { in: { elementId: "p", port: "o" } } } }]);
    expect(Object.keys((out.writes[0]?.record as unknown as { links: object }).links)).toEqual(["in"]);
  });

  it("showing a view element again after its hide landed carries over, and Main's own hide stays", () => {
    const view = (hidden: string[]) => el("v", { kind: "view", name: "Plan", viewType: "floor_plan", props: { hiddenElementIds: hidden } });
    const base = { v: view([]) };
    const branch = [cs(11, { elements: [view(["b"])] }), cs(12, { elements: [view([])] })];
    const main = [cs(11, { elements: [view(["a"])] }), landing(12, 11, { elements: [view(["a", "b"])] })];
    expect(merged("v", base, main, branch)).toMatchObject({ conflicts: [], writes: [{ record: { props: { hiddenElementIds: ["a"] } } }] });
  });

  it("a last link or hide the branch cleared agrees as none, so Main can delete the record afterwards", () => {
    const link = (to: string) => ({ elementId: to, port: "o" });
    const view = (props: Rec) => el("v", { kind: "view", name: "Plan", viewType: "floor_plan", props });
    const cases: [BimElement, BimElement, BimElement][] = [
      [el("x", { links: { a: link("p") } }), el("x"), el("x", { links: { b: link("q") } })],
      [view({ hiddenElementIds: ["a"] }), view({}), view({ hiddenElementIds: ["b"] })],
    ];
    for (const [was, cleared, landed] of cases) {
      const main = [landing(11, 11, { elements: [landed] }), cs(12, { removedIds: [was.id] })];
      expect(merged(was.id, { [was.id]: was }, main, [cs(11, { elements: [cleared] })])).toMatchObject({ conflicts: [], writes: [] });
    }
  });

  it("flags the deletion of a new record that Main recomputed as it landed, instead of missing it", () => {
    const branch = [cs(11, { elements: [el("n", { length: 5 })] }), cs(12, { removedIds: [id("n")] })];
    const main = [landing(11, 11, { elements: [el("n", { length: 6 })], before: { n: null } })];
    expect(merged("n", {}, main, branch).conflicts).toMatchObject([{ elementId: "n", kind: "deleted_on_branch" }]);
    // The same id made separately on both sides never landed: no shared version is invented.
    const apart = [cs(11, { elements: [el("n", { length: 6 })], before: { n: null } })];
    expect(since({}, apart, branch).base(id("n"))).toBeNull();
  });

  it("putting back a record whose deletion landed is a new change", () => {
    const base = { x: el("x") };
    const branch = [cs(11, { removedIds: [id("x")] }), cs(12, { elements: [el("x")] })];
    const main = [landing(11, 11, { removedIds: [id("x")] })];
    expect(merged("x", base, main, branch)).toMatchObject({ conflicts: [], writes: [{ elementId: "x", record: { id: "x" } }] });
  });

  it("checks for a replacement schedule before restoring a deletion that landed", () => {
    const schedule = (key: string, name: string) => el(key, { kind: "view", viewType: "schedule", name });
    const original = schedule("s", "Door list");
    const removed = { ...original, deleted: true };
    const base = { s: original };
    const branch = [cs(11, { elements: [removed] }), cs(12, { elements: [original] })];
    const check = (name: string) => {
      const main = [landing(11, 11, { elements: [removed] }), cs(12, { elements: [schedule("t", name)] })];
      const comparison = since(base, main, branch);
      const onMain = (key: ElementId) => key === "s" ? removed : key === "t" ? schedule("t", name) : null;
      return threeWayMerge(comparison.base, onMain, () => original, [id("s")], [id("s"), id("t")]);
    };
    expect(check("Door list")).toMatchObject({
      writes: [], conflicts: [{ kind: "duplicate_document", elementId: "s", duplicateOfElementId: "t" }],
    });
    expect(check("Window list")).toMatchObject({ writes: [{ elementId: "s", record: original }], conflicts: [] });
  });

  it("an older landing without a branch revision uses what the branch held when it was saved", () => {
    const base = { x: el("x", { mark: "1" }) };
    const branch = [cs(11, { elements: [el("x", { mark: "2" })] }), cs(13, { elements: [el("x", { mark: "3" })] })];
    const main = [landing(12, undefined, { elements: [el("x", { mark: "2" })] })];
    expect(since(base, main, branch).base(id("x"))).toMatchObject({ mark: "2" });
  });

  it.each([11, undefined])("keeps a deletion after a same-millisecond creation landed, source %s", (source) => {
    const fresh = el("fresh", { mark: "A" });
    const committedAt = "2026-11-01T06:00:11.010Z";
    const main = [landing(11, source, { committedAt, elements: [fresh] })];
    const branch = [cs(11, { committedAt, elements: [fresh] }), cs(12, { committedAt, removedIds: [fresh.id] })];
    expect(merged("fresh", {}, main, branch)).toMatchObject({ conflicts: [], writes: [{ elementId: "fresh", record: null }] });
    expect(since({}, main, branch).landedAt(fresh.id)).toBe(11);
  });

  it("keeps a restoration after a legacy removal landed in the same millisecond", () => {
    const original = el("old");
    const main = [landing(11, undefined, { removedIds: [original.id] })];
    const branch = [cs(11, { removedIds: [original.id] }), cs(12, { committedAt: main[0]!.committedAt, elements: [original] })];
    expect(merged("old", { old: original }, main, branch)).toMatchObject({ conflicts: [], writes: [{ elementId: "old", record: original }] });
  });

  it("includes a creation tied with the landing and keeps a later deletion and connection cut", () => {
    const fresh = el("fresh");
    const link: Connection = { id: "c" as Connection["id"], a: { elementId: fresh.id, end: "end" }, b: { elementId: id("other"), end: "start" } };
    const main = [landing(12, undefined, { elements: [fresh], addedConnections: [link] })];
    const branch = [cs(11, { elements: [fresh], addedConnections: [link] }), cs(12, { removedIds: [fresh.id], removedConnections: [link] })];
    const out = since({}, main, branch);
    expect(out.connections).toEqual({ branch: { added: [], removed: [link] }, main: none });
    expect(merged("fresh", {}, main, branch)).toMatchObject({ conflicts: [], writes: [{ elementId: "fresh", record: null }] });
  });

  it("asks before dropping a deletion if a legacy landing recomputed the only candidate", () => {
    const fresh = el("fresh", { length: 5 });
    const main = [landing(12, undefined, { elements: [el("fresh", { length: 6 })], before: { fresh: null } })];
    const branch = [cs(11, { elements: [fresh] }), cs(12, { removedIds: [fresh.id] })];
    expect(merged("fresh", {}, main, branch)).toMatchObject({ writes: [], conflicts: [{ elementId: "fresh", kind: "deleted_on_branch" }] });
  });

  it("honors an explicit revision even when a later edit in that millisecond matches the target", () => {
    const waiting = el("x", { mark: "waiting" });
    const recomputed = el("x", { mark: "recomputed" });
    const branch = [cs(11, { elements: [waiting] }), cs(12, { elements: [recomputed] })];
    const base = { x: el("x", { mark: "base" }) };
    const main = [landing(12, 11, { elements: [recomputed] })];
    expect(since(base, main, branch).base(id("x"))).toBe(base.x);
  });

  describe("branch work saved while an older landing was on its way", () => {
    // Older landings don't say which branch revision they came from, only when they were saved. `recorded` is the same history with it.
    const at = "2026-11-01T06:00:11Z";
    const same = (revision: number, over: Partial<Changeset>) => cs(revision, { ...over, committedAt: at });
    const landed = (sourceRevision: number | undefined, over: Partial<Changeset>) => landing(11, sourceRevision, { ...over, committedAt: at });
    const fresh = el("n", { mark: "1" });
    const x = (mark: string, extra: Rec = {}) => el("x", { mark, ...extra });
    const cases: { name: string; base: Record<string, BimElement>; onMain: Partial<Changeset>; branch: Partial<Changeset>[]; source: number; expected: object }[] = [
      { name: "deleting a record that had just landed new", base: {}, onMain: { elements: [fresh] }, branch: [{ elements: [fresh] }, { removedIds: [id("n")] }], source: 11, expected: { writes: [{ elementId: "n", record: null }], conflicts: [] } },
      { name: "a record made just before it landed", base: {}, onMain: { elements: [fresh] }, branch: [{ elements: [fresh] }], source: 11, expected: { writes: [], conflicts: [] } },
      { name: "a record made, deleted and made again before it landed", base: {}, onMain: { elements: [fresh] }, branch: [{ elements: [fresh] }, { removedIds: [id("n")] }, { elements: [fresh] }], source: 13, expected: { writes: [], conflicts: [] } },
      { name: "a deletion that landed", base: { x: x("1") }, onMain: { removedIds: [id("x")] }, branch: [{ removedIds: [id("x")] }], source: 11, expected: { writes: [], conflicts: [] } },
      { name: "putting back a record whose deletion had just landed", base: { x: x("1") }, onMain: { removedIds: [id("x")] }, branch: [{ removedIds: [id("x")] }, { elements: [x("1")] }], source: 11, expected: { writes: [{ elementId: "x", record: { mark: "1" } }], conflicts: [] } },
      { name: "changing a landed value back", base: { x: x("1") }, onMain: { elements: [x("2")] }, branch: [{ elements: [x("2")] }, { elements: [x("1")] }], source: 11, expected: { writes: [{ elementId: "x", record: { mark: "1" } }], conflicts: [] } },
      { name: "changing a record that landed together with Main's own change to it", base: { x: x("1", { note: "a" }) }, onMain: { elements: [x("2", { note: "main" })] }, branch: [{ elements: [x("2", { note: "a" })] }, { elements: [x("3", { note: "a" })] }], source: 11, expected: { writes: [{ elementId: "x", record: { mark: "3", note: "main" } }], conflicts: [] } },
      { name: "deleting a new record that Main recomputed as it landed", base: {}, onMain: { elements: [el("n", { mark: "1", length: 6 })], before: { n: null } }, branch: [{ elements: [el("n", { mark: "1", length: 5 })] }, { removedIds: [id("n")] }], source: 11, expected: { writes: [], conflicts: [{ elementId: "n", kind: "deleted_on_branch" }] } },
    ];

    it.each(cases.flatMap((c) => [{ ...c, when: "in its own millisecond", gap: 0 }, { ...c, when: "just before it was saved", gap: 1 }]))("$name, $when", ({ base, onMain, branch, source, expected, gap }) => {
      const eid = Object.keys(base)[0] ?? "n";
      const saved = branch.map((over, i) => cs(11 + i, { ...over, committedAt: new Date(Date.parse(at) - gap).toISOString() }));
      const recorded = merged(eid, base, [landed(source, onMain)], saved);
      expect(recorded).toMatchObject(expected);
      expect(merged(eid, base, [landed(undefined, onMain)], saved)).toEqual(recorded);
    });

    it("excludes an old exact match from before another record in the landing existed", () => {
      const stale = el("n", { length: 6 });
      const added = el("y");
      const branch = [
        same(11, { elements: [stale] }),
        same(12, { elements: [el("n", { length: 5 }), added] }),
        same(13, { removedIds: [id("n")] }),
      ];
      const main = (source?: number) => [landed(source, { elements: [stale, added], before: { n: null, y: null } })];
      const recorded = merged("n", {}, main(12), branch);
      expect(recorded).toMatchObject({ writes: [], conflicts: [{ elementId: "n", kind: "deleted_on_branch" }] });
      expect(merged("n", {}, main(), branch)).toEqual(recorded);
    });

    it("asks before discarding a rollback when two versions explain different parts of a landing", () => {
      const base = { x: x("1", { length: 5 }) };
      const branch = [same(11, { elements: [x("2", { length: 5 })] }), same(12, { elements: [x("1", { length: 6 })] })];
      // Main recomputed the length. The earlier version explains the mark, the later one the length.
      const main = (source?: number) => [landed(source, { elements: [x("2", { length: 6 })], before: base })];
      expect(merged("x", base, main(11), branch)).toMatchObject({ writes: [{ elementId: "x", record: { mark: "1", length: 6 } }], conflicts: [] });
      expect(merged("x", base, main(12), branch)).toMatchObject({ writes: [], conflicts: [] });
      expect(merged("x", base, main(), branch)).toMatchObject({ writes: [], alreadyOnMain: [], conflicts: [{ elementId: "x", kind: "both_modified" }] });
    });

    it("keeps a rollback when equally good candidates give the same agreement", () => {
      const base = { x: x("1", { length: 5 }) };
      const branch = [same(11, { elements: [x("2", { length: 5 })] }), same(12, { elements: [x("2", { length: 4 })] }), same(13, { elements: [base.x] })];
      const main = [landed(undefined, { elements: [x("2", { length: 6 })], before: base })];
      expect(merged("x", base, main, branch)).toMatchObject({ writes: [{ elementId: "x", record: { mark: "1", length: 6 } }], conflicts: [] });
    });

    it("deleting a view that landed, after hiding something in it on the way", () => {
      const view = (name: string, props: Rec) => el("v", { kind: "view", name, viewType: "floor_plan", props });
      const branch = [same(11, { elements: [view("B", {})] }), same(12, { elements: [view("B", { hiddenElementIds: ["h"] })] }), cs(13, { removedIds: [id("v")] })];
      const main = [landed(undefined, { elements: [view("B", {})], before: { v: view("A", {}) } })];
      expect(merged("v", { v: view("A", {}) }, main, branch)).toMatchObject({ writes: [{ elementId: "v", record: null }], conflicts: [] });
    });

    it("a value Main had already set itself is Main's, even when the branch once held it", () => {
      // The branch tried mark 2 and went back to 1. Main set 2 itself; the landing only recomputed the length.
      const base = { x: x("1", { length: 5 }) };
      const branch = [same(11, { elements: [x("2", { length: 5 })] }), same(12, { elements: [x("1", { length: 5 })] })];
      const main = [cs(11, { elements: [x("2", { length: 5 })], committedAt: "2026-11-01T06:00:01Z" }), { ...landed(undefined, { elements: [x("2", { length: 6 })], before: { x: x("2", { length: 5 }) } }), revision: 12 }] as Changeset[];
      expect(since(base, main, branch).base(id("x"))).toMatchObject({ mark: "1" });
      expect(merged("x", base, main, branch)).toMatchObject({ writes: [], conflicts: [] });
    });

    it("asks before overwriting Main's own value when an older version matches the landing exactly", () => {
      const base = { x: x("1", { length: 5 }) };
      const before = x("2", { length: 5 });
      const combined = x("2", { length: 6 });
      const branch = [same(11, { elements: [combined] }), same(12, { elements: [x("1", { length: 6 })] })];
      // Main set mark 2 itself. Only the length changed in this landing, and both branch versions explain it.
      const main = (source?: number) => [
        same(11, { elements: [before] }),
        { ...landed(source, { elements: [combined], before: { x: before } }), revision: 12 },
      ] as Changeset[];
      expect(merged("x", base, main(11), branch)).toMatchObject({ writes: [{ record: { mark: "1", length: 6 } }], conflicts: [] });
      expect(merged("x", base, main(12), branch)).toMatchObject({ writes: [], conflicts: [] });
      const ambiguous = { writes: [], conflicts: [{ elementId: "x", kind: "both_modified" }] };
      expect(merged("x", base, main(), branch)).toMatchObject(ambiguous);
      expect(merged("x", base, main().map(cs => ({ ...cs, before: undefined })), branch)).toMatchObject(ambiguous);
    });

    it("settings and connections changed back are new changes too", () => {
      const metric: ModelSettings = { ...settings, unitSystem: "metric" };
      const imperial: ModelSettings = { ...settings, unitSystem: "imperial" };
      const c = { id: "c-1", a: { elementId: id("x"), end: "end" }, b: { elementId: id("y"), end: "start" } } as unknown as Connection;
      const branch = [same(11, { settings: metric, addedConnections: [c] }), same(12, { settings: imperial, removedConnections: [c] })];
      const out = since({}, [landed(undefined, { settings: metric, addedConnections: [c] })], branch);
      expect(out.settings.unitSystem).toBe("metric");
      expect(out.connections).toEqual({ branch: { added: [], removed: [c] }, main: none });
    });
  });

  it("a landing undone on the target moves no base, but an approval from before it stays spent", () => {
    const base = { x: el("x", { mark: "1" }) };
    const branch = [cs(11, { elements: [el("x", { mark: "2" })] })];
    const undo = (revision: number, target: number, mark: string) => cs(revision, { command: { type: "undo", revision: target } as Changeset["command"], elements: [el("x", { mark })] });
    const landed = landing(11, 11, { elements: [el("x", { mark: "2" })] });
    const undone = since(base, [landed, undo(12, 11, "1")], branch);
    expect(undone.base(id("x"))).toMatchObject({ mark: "1" });
    expect(undone.landedAt(id("x"))).toBe(11);
    expect(merged("x", base, [landed, undo(12, 11, "1")], branch)).toMatchObject({ conflicts: [], writes: [{ record: { mark: "2" } }] });
    // Undoing the undo puts the landing back.
    expect(since(base, [landed, undo(12, 11, "1"), undo(13, 12, "2")], branch).base(id("x"))).toMatchObject({ mark: "2" });
  });

  describe("connections", () => {
    const c = (cid: string, a: string, b: string): Connection => ({ id: cid as Connection["id"], a: { elementId: id(a), end: "end" }, b: { elementId: id(b), end: "start" } });
    const made = c("c-made", "x", "y");
    const old = c("c-old", "x", "z");

    it("cutting one that landed is the branch's change, not Main's", () => {
      const out = since({}, [landing(11, 11, { addedConnections: [made] })], [cs(11, { addedConnections: [made] }), cs(12, { removedConnections: [made] })]);
      expect(out.connections).toEqual({ branch: { added: [], removed: [made] }, main: none });
    });

    it("making one again after its cut landed is a new change", () => {
      const out = since({}, [landing(11, 11, { removedConnections: [old] })], [cs(11, { removedConnections: [old] }), cs(12, { addedConnections: [old] })]);
      expect(out.connections).toEqual({ branch: { added: [old], removed: [] }, main: none });
    });

    it("Main cutting a landed one stays Main's change", () => {
      const out = since({}, [landing(11, 11, { addedConnections: [made] }), cs(12, { removedConnections: [made] })], [cs(11, { addedConnections: [made] })]);
      expect(out.connections).toEqual({ branch: none, main: { added: [], removed: [made] } });
    });

    it("one Main made itself, cut by a landing that removed its element, never comes back from the branch", () => {
      const out = since({}, [cs(11, { addedConnections: [made] }), landing(12, 11, { removedConnections: [made] })], [cs(11, { removedIds: [id("x")] })]);
      expect(out.connections).toEqual({ branch: none, main: none });
    });
  });
});
