/**
 * Which parts of a merge hang on which (round 8 step 8b, lane M), and the
 * landing plan: a part lands only when it is approved, has no conflict and
 * depends on no part that waits.
 *
 * Dependencies are read from the kernel's generic shapes only, never a
 * trade's fields: an element's host (`hostId`, `host.segmentId`,
 * `host.elementId`), a service link's source, members and the runs that
 * realise it, a placed point's anchor, the project materials it is made of,
 * and connections through the caller's topology index (`connectionsOf`). A removal is ordered by what the
 * receiving side still stands on (`targetOf`). Cost: the changed set, what it
 * names and its connections; never a model scan.
 */
import { catalogRecordUses } from "../catalog/record-uses";
import { sameCanonicalJson } from "../canonical";
import { serviceNeighbours } from "../connections/links";
import { projectAssetRecordRefs } from "../materials/record-refs";
import { networkOf } from "../network";
import { addonSetupId, setupIdsNeeded, turnsOnSetup } from "../organization/setup";
import { meshFileIdsOf } from "../part-model/mesh-file";
import { underlayVectorsIdOf } from "../spaces/underlay-vectors";
import { linksOf } from "../routing/geometry";
import { routingNeighbours } from "../routing/validate";
import { isLiveElement } from "../store";
import { storedSliderParentRef } from "../straight-slider";
import type { BimElement, Connection, ElementId, ModelState } from "../types";
import { asElementId } from "../types";
import type { Viewport } from "../documents";
import { MODEL_SETTINGS_DISCIPLINE, MODEL_SETTINGS_MERGE_ID, type LandingGroup, type LandingPlan, type MergeConflict, type MergePart, type PartVerdict, type PartWait } from "./merge-types";

export interface DependencyContext {
  /** Connections of an element on the branch head (the topology index). */
  connectionsOf(id: ElementId): readonly Connection[];
  /**
   * A changed element's record on the receiving side now (Main), null when it has none.
   * Absent: only what the branch's records need is ordered, not what a removal would strand.
   */
  targetOf?(id: ElementId): BimElement | null;
  /**
   * Changed elements a conflict holds back, with their branch records. They
   * land nothing here: they are read only so that a moved wall and the parts
   * mounted on it still wait for each other.
   */
  readonly conflicted?: ReadonlyMap<ElementId, BimElement | null>;
  /** Legacy add-on pins on the receiving side, before incoming setup edits. */
  readonly targetSettings?: Pick<ModelState["settings"], "packs"> | undefined;
  /** Add-ons the merge's model settings turn on, by the id their switch would have (`addonsPinnedBy`). */
  readonly addonsInSettings?: readonly string[];
  /** A pack's own references, beyond the generic ones. */
  extraRefsOf?(el: BimElement): readonly ElementId[];
}

/** `connectionsOf` from a model's topology index (built once per head and shared). */
export function topologyConnections(model: Pick<ModelState, "elements" | "connections">): (id: ElementId) => readonly Connection[] {
  const index = networkOf(model);
  return (id) => index.connectionsOf(id);
}

function idAt(value: unknown, key: string): ElementId | null {
  if (typeof value !== "object" || value === null || !(key in value)) return null;
  const v: unknown = Reflect.get(value, key);
  return typeof v === "string" && v !== "" ? asElementId(v) : null;
}

function idsAt(value: unknown, key: string): ElementId[] {
  if (typeof value !== "object" || value === null || !(key in value)) return [];
  const v: unknown = Reflect.get(value, key);
  if (!Array.isArray(v)) return [];
  const out: ElementId[] = [];
  for (const item of v) {
    if (typeof item === "string") out.push(asElementId(item));
    else {
      const id = idAt(item, "elementId");
      if (id) out.push(id);
    }
  }
  return out;
}

function hostRefs(el: BimElement): ElementId[] {
  const out: ElementId[] = [];
  const hostId = idAt(el, "hostId");
  if (hostId) out.push(hostId);
  const host: unknown = "host" in el ? Reflect.get(el, "host") : undefined;
  for (const key of ["segmentId", "elementId"]) {
    const id = idAt(host, key);
    if (id) out.push(id);
  }
  return out;
}

/** The elements a tag, a dimension or a part not placed yet can't be saved without: what it tags or measures, and the level and space it is planned for. */
function namedElements(el: BimElement): ElementId[] {
  const [from, keys]: readonly [unknown, readonly string[]] =
    el.kind === "tag" ? [el, ["targetId"]]
    : el.kind === "dimension" ? [el, ["aId", "bId"]]
    : el.kind === "part" ? [el.planned, ["levelHint", "spaceHint"]]
    : [null, []];
  return keys.flatMap((key) => idAt(from, key) ?? []);
}

/**
 * What a record stands on: its host, type, system and level, what it tags,
 * measures or is planned for, the guide its saved slider travels on, the
 * level its placement, anchor or partition names, the project materials and layer sets it names, and the stored files a type is drawn from. Paper references (a markup's sheet, a tag's view) are left out: the
 * kernel keeps such a record and reports it as orphaned (#1180), so a merge
 * does the same.
 */
export function mergeReferencedIds(el: BimElement): ElementId[] {
  const out = new Set(hostRefs(el));
  if (el.kind === "view" && el.props?.markerLevelId) out.add(asElementId(el.props.markerLevelId));
  if (el.kind === "sheet_set") for (const sheetId of el.sheetIds) out.add(sheetId);
  if (el.kind === "part" && el.supportedRunId) out.add(el.supportedRunId);
  if (el.kind === "part" && el.castInId) out.add(el.castInId);
  const guide = el.kind === "part" ? idAt(storedSliderParentRef(el), "partId") : null;
  if (guide) out.add(guide);
  for (const id of namedElements(el)) out.add(id);
  for (const key of ["levelId", "typeId", "systemId"]) {
    const id = idAt(el, key);
    if (id) out.add(id);
  }
  const placement: unknown = "placement" in el ? Reflect.get(el, "placement") : undefined;
  for (const key of ["levelId", "topLevelId"]) {
    const id = idAt(placement, key);
    if (id) out.add(id);
  }
  if (placement && typeof placement === "object") {
    for (const key of ["topSurface", "baseSurface"]) {
      const surface = idAt(Reflect.get(placement, key), "elementId");
      if (surface) out.add(surface);
    }
  }
  const anchor: unknown = "anchor" in el ? Reflect.get(el, "anchor") : undefined;
  const anchored = idAt(anchor, "levelId");
  if (anchored) out.add(anchored);
  // A partition names its level by id (or, on older records, by name: a name never matches a removed id).
  if (el.partition?.level) out.add(asElementId(el.partition.level));
  for (const id of projectAssetRecordRefs(el)) out.add(id);
  if (el.kind === "part_type") for (const id of meshFileIdsOf(el.definition)) out.add(id);
  if (el.kind === "drawing_underlay") {
    const vecId = underlayVectorsIdOf(el);
    if (vecId) out.add(vecId);
  }
  out.delete(el.id);
  return [...out];
}

/**
 * The drawing a paper record sits on. The kernel keeps the record as an
 * orphan when that drawing goes (#1180), so it orders what lands, never what is removed.
 */
function paperRefs(el: BimElement): ElementId[] {
  const out: ElementId[] = [];
  for (const key of ["viewId", "sheetId"]) {
    const id = idAt(el, key);
    if (id) out.push(id);
  }
  // A paper markup can have a different reviewer from its parent sheet.
  // Do not land it before its drawing exists on Main.
  if (el.kind === "drawing_item") out.push(el.ownerId);
  return out;
}

/** What a record stands on or serves through in the model: hosts, a link's ends, an anchor. */
function modelRefs(el: BimElement): ElementId[] {
  const out = hostRefs(el);
  const source: unknown = "source" in el ? Reflect.get(el, "source") : undefined;
  const sourceId = idAt(source, "elementId");
  if (sourceId) out.push(sourceId);
  out.push(...idsAt(el, "members"), ...idsAt(el, "realizedBy"));
  const at: unknown = "at" in el ? Reflect.get(el, "at") : undefined;
  const anchor = idAt(at, "elementId");
  if (anchor) out.push(anchor);
  for (const key of ["targetId", "parentId", "servedBy"]) {
    const id = idAt(el, key);
    if (id) out.push(id);
  }
  out.push(...idsAt(el, "feeds"), ...idsAt(el, "served"));
  return out;
}

/** The elements a record stands on or serves through: hosts, a link's ends, an anchor, the drawing it is on. */
export function recordRefs(el: BimElement): ElementId[] {
  return [...modelRefs(el), ...paperRefs(el)].filter((id) => id !== el.id);
}

/** Joints stored on both ends (a run and what it connects to, a service link and what it serves): the kernel refuses one end that names the other alone. */
function pairedIds(el: BimElement | null): Set<ElementId> {
  return new Set(el ? [...routingNeighbours(el), ...serviceNeighbours(el)] : []);
}

/** A change of socket on the same neighbour also replaces a joint. A
 * route records the ports at both ends. A logical link records its member's
 * connector in the part's served map. Check both sides of a reassignment,
 * even when the set of neighbour IDs didn't change. */
function changedPorts(before: BimElement, after: BimElement, bind: (other: ElementId) => void): void {
  const previous = new Map(linksOf(before));
  for (const [port, next] of linksOf(after)) {
    const prior = previous.get(port);
    previous.delete(port);
    if (prior?.elementId === next.elementId && prior.port === next.port) continue;
    if (prior) bind(prior.elementId);
    bind(next.elementId);
  }
  for (const prior of previous.values()) bind(prior.elementId);
  if (before.kind !== "part" || after.kind !== "part") return;
  for (const [port, id] of Object.entries(before.served ?? {})) {
    if (after.served?.[port] !== id) bind(id);
  }
  for (const [port, id] of Object.entries(after.served ?? {})) {
    if (before.served?.[port] !== id) bind(id);
  }
}

/**
 * Each part mounted on a wall on the receiving side whose wall the branch
 * moved, when the branch changed the mount too. Landing the wall alone carries
 * that part from its old station and pulls on the runs joined to it, though
 * the branch kept it exactly where it was, removed it or took it off the wall.
 * `stays`: the branch still has the part on the wall, so it needs the wall's new line as well.
 */
function* mountsOnMovedWalls(
  records: ReadonlyMap<ElementId, BimElement | null>,
  conflicted: ReadonlyMap<ElementId, BimElement | null> | undefined,
  targetOf: (id: ElementId) => BimElement | null,
): Generator<{ readonly part: ElementId; readonly wall: ElementId; readonly stays: boolean }> {
  for (const [id, record] of [...records, ...(conflicted ?? [])]) {
    const before = liveOrNull(targetOf(id));
    if (before?.kind !== "part" || before.host?.kind !== "wall_face") continue;
    const after = liveOrNull(record);
    const stays = after?.kind === "part" && after.host?.kind === "wall_face" && after.host.elementId === before.host.elementId;
    if (stays && sameCanonicalJson([before.host, before.position], [after.host, after.position])) continue;
    const wall = asElementId(before.host.elementId);
    const was = liveOrNull(targetOf(wall)), now = liveOrNull(records.get(wall) ?? conflicted?.get(wall));
    if (was?.kind !== "wall" || now?.kind !== "wall") continue;
    if (!sameCanonicalJson([was.start, was.end, was.thickness], [now.start, now.end, now.thickness])) yield { part: id, wall, stays };
  }
}

const liveOrNull = (el: BimElement | null | undefined): BimElement | null => (el && isLiveElement(el) ? el : null);

/**
 * For each changed element, the other changed elements it depends on.
 * `records`: each changed element's branch record (null, or `deleted`, when
 * the branch removed it). Connections between two changed elements bind both
 * ways.
 *
 * A removed element's own references bind nothing, but with `targetOf` it
 * waits for every changed element that stands on it on the receiving side
 * and no longer does on the branch: landing the removal first would strand
 * that record. A joint stored on both ends that the branch made or cut binds
 * both ends. A joint both sides already have binds nothing new, so either
 * end can still land alone. A wall and a part mounted on it bind both ways
 * when the branch moved both, also when a conflict holds one of them back. A
 * moved wall waits for a part the branch removed or took off it.
 */
export function mergeDependencies(records: ReadonlyMap<ElementId, BimElement | null>, ctx: DependencyContext): Map<ElementId, ElementId[]> {
  const deps = new Map<ElementId, Set<ElementId>>();
  const pinned = new Set(ctx.targetSettings?.packs?.map((p) => addonSetupId(p.id)));
  const add = (from: ElementId, to: ElementId) => {
    if (from === to || !records.has(to)) return;
    const on = deps.get(from);
    if (on) on.add(to);
    else deps.set(from, new Set([to]));
  };
  // An edit to a material both sides have holds nothing back: only a missing one is refused.
  const inPlace = (ref: ElementId) => liveOrNull(records.get(ref))?.kind === "service_catalog" && liveOrNull(ctx.targetOf?.(ref)) !== null;
  for (const [id, written] of records) {
    const record = liveOrNull(written);
    // Require the same physical supports that a removal would otherwise strand.
    const needs = new Set(record ? [...recordRefs(record), ...mergeReferencedIds(record), ...(ctx.extraRefsOf?.(record) ?? [])] : []);
    for (const ref of needs) if (!inPlace(ref)) add(id, ref);
    // A discipline or an add-on the same merge turns on goes first: the receiving side refuses what it doesn't know yet.
    for (const name of record ? setupIdsNeeded(record) : []) {
      const setup = asElementId(name);
      const activated = turnsOnSetup(records.get(setup));
      const newlyPinned = ctx.addonsInSettings?.includes(name);
      if (!activated && !newlyPinned) continue;
      // A live switch takes precedence over an older settings pin, even when off.
      const target = liveOrNull(ctx.targetOf?.(setup));
      if (target ? turnsOnSetup(target) : pinned.has(name)) continue;
      if (newlyPinned) deps.set(id, (deps.get(id) ?? new Set()).add(MODEL_SETTINGS_MERGE_ID));
      if (activated) add(id, setup);
    }
    for (const c of ctx.connectionsOf(id)) {
      const other = c.a.elementId === id ? c.b.elementId : c.a.elementId;
      add(id, other);
      add(other, id);
    }
    if (!ctx.targetOf) continue;
    const target = liveOrNull(ctx.targetOf(id));
    if (target) {
      for (const ref of [...modelRefs(target), ...mergeReferencedIds(target), ...(ctx.extraRefsOf?.(target) ?? [])]) {
        if (!needs.has(ref) && records.has(ref) && !liveOrNull(records.get(ref))) add(ref, id);
      }
    }
    const bind = (other: ElementId) => {
      if (!records.has(other)) return;
      add(id, other);
      add(other, id);
    };
    const was = pairedIds(target);
    const now = pairedIds(record);
    for (const other of was) if (!now.has(other)) bind(other);
    for (const other of now) if (!was.has(other)) bind(other);
    if (target && record && was.size && now.size) changedPorts(target, record, bind);
  }
  if (ctx.targetOf) {
    const wait = (from: ElementId, on: ElementId) => deps.set(from, (deps.get(from) ?? new Set()).add(on));
    for (const { part, wall, stays } of mountsOnMovedWalls(records, ctx.conflicted, ctx.targetOf)) {
      wait(wall, part);
      if (stays) wait(part, wall);
    }
    placementDependencies(records, ctx.targetOf, add);
    catalogDependencies(records, ctx.targetOf, add);
  }
  return new Map([...deps].map(([id, on]) => [id, [...on]]));
}

/** Follow the catalog row's own name matching in both directions. A use needs its new
 * record first. A removal needs the changes that release the old name first. */
function catalogDependencies(records: ReadonlyMap<ElementId, BimElement | null>, targetOf: (id: ElementId) => BimElement | null | undefined, add: (from: ElementId, to: ElementId) => void): void {
  const added: BimElement[] = [];
  const removed: BimElement[] = [];
  for (const [id, written] of records) {
    const next = liveOrNull(written);
    if (next && next.kind !== "service_catalog") continue;
    const target = liveOrNull(targetOf(id));
    if (next && !target) added.push(next);
    if (!next && target?.kind === "service_catalog") removed.push(target);
  }
  if (!added.length && !removed.length) return;
  const before: Record<string, BimElement> = {};
  const after: Record<string, BimElement> = {};
  for (const [id, written] of records) {
    const target = removed.length ? liveOrNull(targetOf(id)) : null;
    if (target) before[id] = target;
    const next = added.length ? liveOrNull(written) : null;
    if (next) after[id] = next;
  }
  for (const record of added) for (const user of catalogRecordUses(record, after)) add(user, record.id);
  for (const record of removed) for (const user of catalogRecordUses(record, before)) add(record.id, user);
}

/**
 * A newly placed view waits for the changes that free its spot: the same view
 * leaving a sheet, or another placement on its sheet leaving or moving. A view
 * placed again under a new id lands together with the removal of the old one.
 */
function placementDependencies(
  records: ReadonlyMap<ElementId, BimElement | null>,
  targetOf: (id: ElementId) => BimElement | null,
  add: (from: ElementId, to: ElementId) => void,
): void {
  const freedByView = new Map<ElementId, ElementId[]>();
  const freedBySheet = new Map<ElementId, ElementId[]>();
  const added: Viewport[] = [];
  const push = (map: Map<ElementId, ElementId[]>, key: ElementId, id: ElementId) => {
    const list = map.get(key);
    if (list) list.push(id);
    else map.set(key, [id]);
  };
  for (const [id, written] of records) {
    const record = liveOrNull(written);
    const target = liveOrNull(targetOf(id));
    if (target?.kind === "viewport") {
      if (!record) push(freedByView, target.viewId, id);
      push(freedBySheet, target.sheetId, id);
    } else if (record?.kind === "viewport") {
      added.push(record);
    }
  }
  for (const viewport of added) {
    for (const old of freedByView.get(viewport.viewId) ?? []) {
      add(viewport.id, old);
      add(old, viewport.id);
    }
    for (const old of freedBySheet.get(viewport.sheetId) ?? []) add(viewport.id, old);
  }
}

/**
 * Partition landing parts into atomic `LandingGroup`s via Tarjan's strongly
 * connected components algorithm, emitted in deterministic dependency-first
 * topological order.
 *
 * Edge `i -> j` (`i !== j`) means part `i` depends on part `j` (`j` must land
 * before `i`). Tarjan's natural finish order emits every dependency SCC before
 * every SCC that depends on it. Within each SCC, member parts stay sorted in
 * their original `parts` order. Standalone `model_settings` groups with no
 * outgoing dependencies are placed first so updated tolerances/packs take
 * effect before element validation runs.
 */
export function groupLandingParts(
  parts: readonly MergePart[],
  deps: ReadonlyMap<ElementId, readonly ElementId[]>,
): LandingGroup[] {
  /** One part in the search: where it sits in `parts`, the parts it waits for, and Tarjan's marks. */
  interface Node {
    readonly at: number;
    readonly part: MergePart;
    needs: readonly Node[];
    /** -1 until visited. */
    index: number;
    lowlink: number;
    onStack: boolean;
  }
  const inOrder = (a: Node, b: Node) => a.at - b.at;
  const nodes = parts.map((part, at): Node => ({ at, part, needs: [], index: -1, lowlink: 0, onStack: false }));

  const nodeOf = new Map<ElementId, Node>();
  for (const node of nodes) for (const id of node.part.elementIds) nodeOf.set(id, node);

  for (const node of nodes) {
    const targets = new Set<Node>();
    for (const id of node.part.elementIds) {
      for (const on of deps.get(id) ?? []) {
        const needed = nodeOf.get(on);
        if (needed && needed !== node) targets.add(needed);
      }
    }
    node.needs = [...targets].sort(inOrder);
  }

  let nextIndex = 0;
  const stack: Node[] = [];
  const sccs: Node[][] = [];
  const visit = (node: Node): { readonly node: Node; edge: number } => {
    node.index = nextIndex;
    node.lowlink = nextIndex;
    nextIndex += 1;
    stack.push(node);
    node.onStack = true;
    return { node, edge: 0 };
  };

  // Iterative Tarjan SCC so deep dependency chains never overflow the call stack.
  for (const start of nodes) {
    if (start.index !== -1) continue;
    const frames = [visit(start)];

    for (let frame = frames.at(-1); frame; frame = frames.at(-1)) {
      const { node } = frame;
      const needed = node.needs[frame.edge];
      if (needed) {
        frame.edge += 1;
        if (needed.index === -1) frames.push(visit(needed));
        else if (needed.onStack && needed.index < node.lowlink) node.lowlink = needed.index;
        continue;
      }
      frames.pop();
      const parent = frames.at(-1)?.node;
      if (parent && node.lowlink < parent.lowlink) parent.lowlink = node.lowlink;
      if (node.lowlink !== node.index) continue;
      // Everything stacked since this part waits on it in a loop: together they are one group.
      const comp = stack.splice(stack.lastIndexOf(node));
      for (const member of comp) member.onStack = false;
      sccs.push(comp.sort(inOrder));
    }
  }

  const isStandaloneSettings = ([only, ...others]: readonly Node[]): boolean =>
    others.length === 0 && only?.part.discipline === MODEL_SETTINGS_DISCIPLINE && only.needs.length === 0;

  const settingsFirst: Node[][] = [];
  const rest: Node[][] = [];
  for (const comp of sccs) {
    if (isStandaloneSettings(comp)) settingsFirst.push(comp);
    else rest.push(comp);
  }

  return [...settingsFirst, ...rest].map((comp): LandingGroup => {
    const groupParts = comp.map((node) => node.part);
    const seenIds = new Set<ElementId>();
    const elementIds: ElementId[] = [];
    const seenDisc = new Set<string>();
    const disciplines: string[] = [];
    for (const p of groupParts) {
      if (!seenDisc.has(p.discipline)) {
        seenDisc.add(p.discipline);
        disciplines.push(p.discipline);
      }
      for (const id of p.elementIds) {
        if (!seenIds.has(id)) {
          seenIds.add(id);
          elementIds.push(id);
        }
      }
    }
    return { parts: groupParts, elementIds, disciplines };
  });
}

/** The waits a part has before dependencies: conflicts and approvals (from `partApprovalWaits`). */
export type PartGate = (part: MergePart) => readonly PartWait[];

function waitWords(part: MergePart, waits: readonly PartWait[], label: (discipline: string) => string, name: (id: ElementId) => string): string | null {
  const first = waits[0];
  if (!first) return null;
  const what = label(part.discipline);
  switch (first.kind) {
    case "conflict":
      return `${what} has ${first.elementIds.length === 1 ? "a conflict" : `${first.elementIds.length} conflicts`} with Main to resolve on the branch first.`;
    case "approval":
      return `${what} is waiting for approval from ${first.waitingFor.join(", ")}.`;
    case "no_lead":
      return `${what} waits: no one is named for it and no project lead is named. Name one in Manage › Responsibilities.`;
    case "depends_on":
      return `${what} can't land alone: ${name(first.elementId)} depends on ${name(first.on)} in ${label(first.discipline)}, which is still waiting.`;
  }
}

/**
 * The landing plan: every part's verdict. A part lands when its gate has no
 * waits and none of its elements depends on an element of a part that
 * doesn't land; that repeats until nothing changes, so a chain of waits is
 * followed to its end.
 */
export function planLanding(
  parts: readonly MergePart[],
  gate: PartGate,
  deps: ReadonlyMap<ElementId, readonly ElementId[]>,
  conflicts: readonly MergeConflict[],
  words: { readonly label: (discipline: string) => string; readonly name: (id: ElementId) => string },
): LandingPlan {
  const conflicted = new Set(conflicts.map((c) => c.elementId));
  const partOf = new Map<ElementId, number>();
  parts.forEach((p, i) => p.elementIds.forEach((id) => partOf.set(id, i)));
  const waits: PartWait[][] = parts.map((p) => {
    const own: PartWait[] = [];
    const clash = p.elementIds.filter((id) => conflicted.has(id));
    if (clash.length > 0) own.push({ kind: "conflict", elementIds: clash });
    own.push(...gate(p));
    return own;
  });
  let moved = true;
  while (moved) {
    moved = false;
    parts.forEach((p, i) => {
      if ((waits[i] ?? []).length > 0) return;
      for (const id of p.elementIds) {
        const blocker = (deps.get(id) ?? []).find((on) => {
          const j = partOf.get(on);
          return j !== undefined && j !== i && (waits[j] ?? []).length > 0;
        });
        if (blocker === undefined) continue;
        const j = partOf.get(blocker);
        const discipline = j === undefined ? p.discipline : (parts[j]?.discipline ?? p.discipline);
        waits[i] = [{ kind: "depends_on", discipline, elementId: id, on: blocker }];
        moved = true;
        return;
      }
    });
  }
  const verdicts: PartVerdict[] = parts.map((part, i) => {
    const w = waits[i] ?? [];
    return { part, lands: w.length === 0, waits: w, words: waitWords(part, w, words.label, words.name) };
  });
  const landingParts = verdicts.filter((v) => v.lands).map((v) => v.part);
  return {
    verdicts,
    landingElementIds: landingParts.flatMap((p) => p.elementIds),
    landingGroups: groupLandingParts(landingParts, deps),
  };
}
