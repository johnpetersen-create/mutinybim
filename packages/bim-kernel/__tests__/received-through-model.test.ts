/**
 * @jest-environment node
 *
 * `receivedThrough` against a slow model of the truth. Random forks, edits,
 * deletes, connections, merges, undos and rebases over five branches. The model carries,
 * for every branch and record, each version that ever reached it. The rule may
 * prove less than that. It must never say a branch received a version it
 * didn't. Merging into the line a branch came from, Main included, and updating
 * from it must never replace a version the other side didn't have.
 * Seeded: a failure names its seed.
 */
import { asElementId, receivedThrough, sinceLandings, startStillNamed, type BimElement, type BranchStart, type CarryingLine, type Changeset, type ElementId, type ModelSettings, type ReceivedThrough, type ReceivedThroughInput } from "@permitzip/bim-kernel";
import { commonAncestor, lineageChain, lineageLookup, netConnectionChanges, type Lineage } from "@permitzip/bim-kernel/lineages";

const IDS = ["r1", "r2", "r3", "r4"].map(asElementId);
/** Connections: made or cut. */
const JOINTS = ["j1", "j2"].map(asElementId);
const isJoint = (id: ElementId) => JOINTS.includes(id);
const NAMES = ["a", "b", "c", "d", "e"];
const MAIN = "main";
const modelOf = (name: string) => (name === MAIN ? "m" : `m~${name}`);

/** Small seeded generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One write of a record or a connection: `mark` is unique, for a deletion or a cut too. */
interface Version {
  readonly mark: number;
  readonly record: BimElement | null;
}
type Reached = ReadonlyMap<ElementId, ReadonlySet<number>>;

interface Branch {
  readonly name: string;
  parent: { readonly name: string; readonly revision: number } | null;
  state: "open" | "closed";
  /** Its own changesets, and what each wrote. */
  own: { readonly cs: Changeset; readonly wrote: ReadonlyMap<ElementId, Version> }[];
  now: Map<ElementId, Version>;
  /** The truth: every version that reached this branch, by record. */
  reached: Reached;
  /** Every version it ever had, taken back since or not. */
  seen: Reached;
  /** What it was before each change, for undoing it. */
  readonly before: Map<number, { readonly now: Map<ElementId, Version>; readonly reached: Reached }>;
}

const also = (reached: Reached, more: Iterable<readonly [ElementId, Iterable<number>]>): Reached => {
  const out = new Map([...reached].map(([id, marks]) => [id, new Set(marks)]));
  for (const [id, marks] of more) out.set(id, new Set([...(out.get(id) ?? []), ...marks]));
  return out;
};

function world(seed: number) {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => {
    const hit = list[Math.floor(next() * list.length)];
    if (hit === undefined) throw new Error("nothing to pick from");
    return hit;
  };
  const chance = (p: number) => next() < p;
  let clock = Date.parse("2026-11-01T06:00:00Z");
  let marks = 0;
  /** What each version of a record says. */
  const content = new Map<number, string>();
  /** The versions that joined a connection. */
  const joined = new Set<number>();
  const all = new Map<string, Branch>([[MAIN, { name: MAIN, parent: null, state: "open", own: [], now: new Map(), reached: new Map(), seen: new Map(), before: new Map() }]]);
  const get = (name: string): Branch => {
    const hit = all.get(name);
    if (!hit) throw new Error(`no branch ${name}`);
    return hit;
  };
  const head = (b: Branch) => b.own.at(-1)?.cs.revision ?? b.parent?.revision ?? 0;
  const startOf = (b: Branch): BranchStart => ({ baseRevision: b.parent?.revision ?? 0, ...(b.parent && b.parent.name !== MAIN ? { parentBranchId: b.parent.name } : {}) });
  /** A branch's whole line up to a revision, over its parents. */
  const line = (b: Branch, to = head(b)): Branch["own"] => [
    ...(b.parent ? line(get(b.parent.name), Math.min(to, b.parent.revision)) : []),
    ...b.own.filter((x) => x.cs.revision <= to),
  ];
  const changeset = (revision: number, command: object, wrote: ReadonlyMap<ElementId, Version>): Changeset => ({
    revision, command, committedAt: new Date((clock += 1000)).toISOString(),
    elements: [...wrote].flatMap(([id, v]) => (v.record && !isJoint(id) ? [v.record] : [])),
    removedIds: [...wrote].flatMap(([id, v]) => (v.record || isJoint(id) ? [] : [id])),
    addedConnections: [...wrote].flatMap(([id, v]) => (v.record && isJoint(id) ? [v.record] : [])),
    removedConnections: [...wrote].flatMap(([id, v]) => (v.record || !isJoint(id) ? [] : [{ id }])),
  }) as unknown as Changeset;
  const write = (b: Branch, command: object, wrote: ReadonlyMap<ElementId, Version>) => {
    b.own.push({ cs: changeset(head(b) + 1, command, wrote), wrote });
    for (const [id, v] of wrote) b.now.set(id, v);
  };

  const edit = (b: Branch) => {
    const id = pick(chance(0.35) ? JOINTS : IDS);
    const was = b.now.get(id)?.record;
    const mark = ++marks;
    // A few marks repeat, as when someone puts an earlier value back.
    const record = isJoint(id) ? (was ? null : ({ id } as unknown as BimElement)) : was && chance(0.4) ? null : ({ id, kind: "part", version: mark, authoredRev: {}, typeId: "pt", values: {}, mark: chance(0.15) ? "again" : `${mark}` } as unknown as BimElement);
    if (record && isJoint(id)) joined.add(mark);
    if (record && !isJoint(id)) content.set(mark, (record as unknown as { mark: string }).mark);
    const kept = { now: new Map(b.now), reached: b.reached };
    write(b, { type: "set_parameters" }, new Map([[id, { mark, record }]]));
    b.before.set(head(b), kept);
    b.reached = also(b.reached, [[id, [mark]]]);
    b.seen = also(b.seen, b.reached);
  };
  const fork = (name: string, from: Branch) => {
    all.set(name, { name, parent: { name: from.name, revision: head(from) }, state: "open", own: [], now: new Map(from.now), reached: from.reached, seen: from.seen, before: new Map() });
  };
  /** What a merge would write: the source's version of a record the target never saw. A person sometimes keeps the target's instead. */
  const incoming = (from: Branch, to: Branch, ids: readonly ElementId[]) => new Map(ids.flatMap((id): [ElementId, Version][] => {
    const theirs = from.now.get(id);
    // One both hold, or neither does, has nothing to write.
    if (isJoint(id) && !theirs?.record === !to.now.get(id)?.record) return [];
    return theirs && !to.reached.get(id)?.has(theirs.mark) && !chance(0.2) ? [[id, theirs]] : [];
  }));
  const merge = (from: Branch, to: Branch) => {
    const partOnly = to.name === MAIN || chance(0.2);
    const both = [...IDS, ...JOINTS];
    const ids = partOnly ? both.filter(() => chance(0.6)) : both;
    const wrote = incoming(from, to, ids);
    if (partOnly && wrote.size === 0) return;
    const kept = { now: new Map(to.now), reached: to.reached };
    const command = {
      type: "merge_branch_part", branchModelId: modelOf(from.name), discipline: "branch", label: "Merge",
      // Main's landings record no start. Picked records into a branch record no revision.
      ...(to.name === MAIN ? { sourceRevision: head(from) } : partOnly ? {} : { sourceRevision: head(from), sourceFork: startOf(from) }),
    };
    write(to, command, wrote);
    to.before.set(head(to), kept);
    // A merge of the whole branch brings everything it ever had. One of picked records brings those.
    to.reached = also(to.reached, partOnly ? [...wrote].map(([id]) => [id, from.reached.get(id) ?? []] as const) : from.reached);
    to.seen = also(to.seen, to.reached);
  };
  const undo = (b: Branch) => {
    const last = b.own.at(-1);
    const was = last && b.before.get(last.cs.revision);
    if (!last || !was) return;
    // Taking back a record the branch didn't have before is a deletion of its own.
    const back = new Map([...last.wrote.keys()].map((id): [ElementId, Version] => [id, was.now.get(id) ?? { mark: ++marks, record: null }]));
    write(b, { type: "undo", revision: last.cs.revision }, back);
    b.reached = also(was.reached, [...back].map(([id, v]) => [id, [v.mark]] as const));
    b.seen = also(b.seen, b.reached);
  };
  const rebase = (b: Branch) => {
    if (!b.parent || [...all.values()].some((c) => c.parent?.name === b.name && c.state === "open")) return;
    const parent = get(b.parent.name);
    if (head(parent) <= b.parent.revision || parent.state !== "open") return;
    const touched = new Set(b.own.flatMap((x) => [...x.wrote.keys()]));
    const keep = new Map([...b.now].filter(([id, v]) => touched.has(id) && !parent.reached.get(id)?.has(v.mark)));
    b.parent = { name: parent.name, revision: head(parent) };
    b.own = [];
    b.before.clear();
    b.now = new Map(parent.now);
    if (keep.size > 0) write(b, { type: "merge_branch_part", branchModelId: modelOf(b.name), discipline: "rebase", label: "Rebase" }, keep);
    b.reached = also(b.reached, parent.reached);
    b.seen = also(b.seen, b.reached);
  };

  for (let step = 0; step < 45; step++) {
    const open = [...all.values()].filter((b) => b.state === "open");
    const branches = open.filter((b) => b.name !== MAIN);
    const unused = NAMES.find((n) => !all.has(n));
    const roll = next();
    if (unused && (branches.length < 2 || roll < 0.12)) fork(unused, pick(open));
    else if (roll < 0.5) edit(pick(open));
    else if (roll < 0.8) {
      const [from, to] = [pick(branches), pick(open)];
      if (from !== to) merge(from, to);
    } else if (roll < 0.86) undo(pick(branches));
    else if (roll < 0.94) rebase(pick(branches));
    else if (branches.length > 3) pick(branches).state = "closed";
  }

  const lineages = [...all.values()].map((b) => ({ id: b.name, parent: b.parent && { lineageId: b.parent.name, revision: b.parent.revision }, state: b.state }) as unknown as Lineage);
  const lookup = lineageLookup(lineages);
  return { all, get, head, line, startOf, lookup, content, joined };
}

/**
 * What a branch merging into the line it came from (Main or another branch), or updating from it, settles without asking.
 * Where the carried work decides, one side's version replaces the other's only when that side had received it. Answers how many it decided.
 */
function checkQuiet(where: string, w: ReturnType<typeof world>, x: Branch, b: Branch, input: Omit<ReceivedThroughInput, "lines">, received: ReceivedThrough): number {
  const settings = {} as unknown as ModelSettings;
  const base = {
    branchModelId: input.source.modelId, baseRevision: input.source.from, base: input.source.base, baseSettings: settings,
    branchChanges: input.source.changes, targetChanges: input.target.changes,
    connections: { branch: netConnectionChanges(input.source.changes, input.source.from, w.head(x)), main: netConnectionChanges(input.target.changes, input.source.from, w.head(b)) },
  };
  const [since, without] = [sinceLandings({ ...base, received }), sinceLandings(base)];
  const says = (el: BimElement | null) => (el as { mark?: string } | null)?.mark ?? null;
  // The same value written twice is one version. A record deleted twice is gone once, so putting it back loses nothing. A connection is joined or it isn't.
  const same = (mark: number, was: number) => mark === was || (w.content.get(mark) === w.content.get(was) && w.joined.has(mark) === w.joined.has(was));
  const had = (side: Branch, id: ElementId, version: Version | undefined) => !version || [...(side.seen.get(id) ?? [])].some((mark) => same(mark, version.mark));
  let decided = 0;
  for (const id of IDS) {
    const [ours, theirs, agreed] = [input.source.now(id), input.target.now(id), since.base(id)].map((el) => says(el ?? null));
    if (ours === theirs || since.base.uncertainLandings?.has(id)) continue;
    // What the branch's own landings decide is `since-landings`' own test.
    if (agreed === says(without.base(id))) continue;
    decided++;
    if (agreed === theirs && !had(x, id, b.now.get(id))) throw new Error(`${where}: merging replaces ${id}, which ${x.name} never had`);
    if (agreed === ours && !had(b, id, x.now.get(id))) throw new Error(`${where}: updating replaces ${id}, which ${b.name} never had`);
  }
  for (const id of JOINTS) {
    const cut = (list: readonly { readonly id: string }[]) => list.some((c) => c.id === id);
    if (cut(since.connections.branch.removed) === cut(without.connections.branch.removed) && cut(since.connections.main.removed) === cut(without.connections.main.removed)) continue;
    decided++;
    if (cut(since.connections.branch.removed) && input.source.now(id) === null && b.now.get(id)?.record && !had(x, id, b.now.get(id))) throw new Error(`${where}: merging cuts ${id}, which ${x.name} never had`);
    if (cut(since.connections.main.removed) && x.now.get(id)?.record && !had(b, id, x.now.get(id))) throw new Error(`${where}: updating cuts ${id}, which ${b.name} never had`);
  }
  return decided;
}

/** Checks every merge the host could be asked for as it stands. Answers how much was proven. */
function check(seed: number): { readonly proven: number; readonly deletions: number; readonly joints: number; readonly quiet: number } {
  const w = world(seed);
  let proven = 0, deletions = 0, joints = 0, quiet = 0;
  const open = [...w.all.values()].filter((b) => b.state === "open");
  const named = (b: Branch) => startStillNamed(lineageChain(w.lookup, b.name));
  for (const x of open) for (const b of open) {
    // The host doesn't ask when either line may have been renumbered below its start.
    if (x === b || x.name === MAIN || !named(x) || !named(b)) continue;
    const from = commonAncestor(w.lookup, x.name, b.name).revision;
    const xs = w.line(x), bs = w.line(b);
    const versionAt = (id: ElementId, revision: number) => xs.findLast((c) => c.cs.revision <= revision && c.wrote.has(id))?.wrote.get(id);
    const since = (list: Branch["own"], after: number) => list.filter((c) => c.cs.revision > after).map((c) => c.cs);
    const lines = new Map<string, CarryingLine | null>();
    const input = {
      source: { modelId: modelOf(x.name), start: w.startOf(x), head: w.head(x), from, base: (id: ElementId) => versionAt(id, from)?.record ?? null, changes: since(xs, from), now: (id: ElementId) => x.now.get(id)?.record ?? null },
      target: { sharedRevision: from, after: from, changes: since(bs, from), now: (id: ElementId) => b.now.get(id)?.record ?? null },
      lines,
    };
    let out = receivedThrough(input);
    while (out.missing.length > 0) {
      for (const modelId of out.missing) {
        const a = w.get(modelId.slice(2));
        const shared = commonAncestor(w.lookup, x.name, a.name).revision;
        lines.set(modelId, named(a) ? { start: w.startOf(a), head: w.head(a), sharedRevision: shared, changes: since(w.line(a), shared) } : null);
      }
      out = receivedThrough(input);
    }
    if (x.parent?.name === b.name) quiet += checkQuiet(`seed ${seed}: ${x.name} and ${b.name}`, w, x, b, input, out);
    for (const [id, revision] of [...out.revisions, ...[...out.connectionRevisions].map(([id, at]) => [asElementId(id), at] as const)]) {
      const claimed = versionAt(id, revision);
      if (!claimed) continue;
      proven++;
      if (!claimed.record) deletions++;
      const where = `seed ${seed}: ${x.name} into ${b.name}, ${id} at Rev ${revision}`;
      // Two people can write the same value. Then either one is the same base. A deletion has to be the very one.
      const arrived = (was: number) => [...(b.reached.get(id) ?? [])].some((mark) => mark === was || (w.content.has(was) && w.content.get(mark) === w.content.get(was)));
      if (!arrived(claimed.mark)) throw new Error(`${where} never reached it (version ${claimed.mark})`);
      if (isJoint(id)) {
        joints++;
        continue;
      }
      expect(out.records.get(id) ?? null).toBe(claimed.record);
      if (out.settled.has(id) && !arrived(x.now.get(id)?.mark ?? -1)) throw new Error(`${where} isn't settled`);
    }
  }
  return { proven, deletions, joints, quiet };
}

it("never claims a version a branch didn't receive, and never replaces one the other side didn't have", () => {
  let proven = 0, deletions = 0, joints = 0, quiet = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const seen = check(seed);
    proven += seen.proven;
    deletions += seen.deletions;
    joints += seen.joints;
    quiet += seen.quiet;
  }
  // Enough was proven for the check to mean something.
  expect(proven).toBeGreaterThan(500);
  expect(deletions).toBeGreaterThan(50);
  expect(joints).toBeGreaterThan(50);
  expect(quiet).toBeGreaterThan(50);
});
