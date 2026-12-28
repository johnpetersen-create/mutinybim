import { IncrementalTotals, type NetworkAdapter, formatQuantity, type QuantityKey, mergePipeDesign, serviceOf, type PipeDesign, elementsOfKind, loadPointLoad, primaryQuantity, runEndOf, typicalEdgeFactor } from "@permitzip/bim-kernel";
import { isHotWaterCoupler } from "./water-heater";
import { elementHydraulics, PipeHydraulicsEngine, pipeLoadWalk, type PipeWarning } from "../routing/pipe/hydraulics";
import type { MepSystem, BimElement, ElementId, ModelState } from "@permitzip/bim-kernel";

type Elements = Readonly<Record<string, BimElement>>;

/**
 * What every pipe carries, kept live: the plumbing adapter on the network
 * engine (connections/network.ts). The tree and each node's own load come
 * from the same walk as the pipe report (`pipeLoadWalk`), so a pipe's
 * "Carries…" line, its report and its field values agree.
 *
 * `advance(model, changedIds)` is told what an edit changed. A load point
 * whose value changed moves only its own branch (O(depth)); anything that
 * changes the shape of a system rebuilds that system on the next read.
 */
export interface PipeCarries {
  readonly systemId: ElementId;
  readonly quantity: QuantityKey;
  readonly value: number;
}

interface CachedSystem {
  readonly system: MepSystem;
  /** Disconnected runs can share a system id. Each node belongs to one walk. */
  readonly totals: Map<string, IncrementalTotals<string>>;
  readonly roots: Set<string>;
  complete: boolean;
  /** Elements the walk read, as read: a different object means the system changed. */
  readonly members: Map<string, BimElement | undefined>;
  /** A water heater joins this system to another: edits on either side rebuild both. */
  coupled: boolean;
  /** Group records the walk's typical factors read (also in `members`). */
  readonly groupIds: Set<string>;
}

export interface PlumbingEngineOptions {
  readonly firm?: PipeDesign;
}

export class PlumbingNetworkEngine {
  private readonly systems = new Map<string, CachedSystem>();
  private readonly systemOfMember = new Map<string, string>();
  /** Group records each cached system read: one typical's records can cross its cold, hot and sanitary systems. */
  private readonly systemsOfGroup = new Map<string, Set<string>>();
  private elementsSeen: Elements | null = null;
  private runsBySystem: Map<string, ElementId[]> | null = null;
  readonly stats = { built: 0, deltas: 0, rebuilds: 0 };

  constructor(private readonly options: PlumbingEngineOptions = {}) {}

  /** What a pipe (segment or fitting) carries, in its system's quantity. Null for vent, duct and unrouted systems. */
  carries(model: ModelState, elementId: string): PipeCarries | null {
    const el = model.elements[elementId];
    if (el?.kind !== "run_segment" && el?.kind !== "run_fitting") return null;
    const cached = this.system(model, el.systemId);
    if (!cached) return null;
    if (!cached.totals.has(el.id)) this.addComponent(model.elements, cached, el.id);
    const totals = cached.totals.get(el.id);
    if (!totals) return null;
    const quantity = primaryQuantity(cached.system.systemKind);
    return quantity ? { systemId: cached.system.id, quantity, value: totals.totalOf(el.id) } : null;
  }

  /** What a whole system carries across all services or outfalls. */
  systemTotal(model: ModelState, systemId: string): PipeCarries | null {
    const cached = this.system(model, systemId);
    if (!cached) return null;
    // A pipe read walks only its component. Enumerate the remaining runs once,
    // and only when asked for the total across the entire system.
    if (!cached.complete) {
      if (!this.runsBySystem) {
        // Share the index across all system rows in a schedule.
        this.runsBySystem = new Map();
        for (const run of elementsOfKind(model.elements, "run_segment", "run_fitting")) {
          const ids = this.runsBySystem.get(run.systemId);
          if (ids) ids.push(run.id);
          else this.runsBySystem.set(run.systemId, [run.id]);
        }
      }
      for (const id of this.runsBySystem.get(systemId) ?? []) {
        if (!cached.totals.has(id)) this.addComponent(model.elements, cached, id);
      }
      cached.complete = true;
    }
    const quantity = primaryQuantity(cached.system.systemKind);
    if (!quantity || !cached.roots.size) return null;
    let total = 0;
    for (const root of cached.roots) {
      const totals = cached.totals.get(root);
      if (!totals) throw new Error(`${cached.system.name} has no total for the pipes that start at ${root}, so its load can't be added up.`);
      total += totals.totalOf(root);
    }
    return { systemId: cached.system.id, quantity, value: total };
  }

  /**
   * Bring cached totals up to `model` after an edit that changed `changedIds`.
   * Returns the run elements whose carried value changed, plus every member of
   * a system that has to be rebuilt.
   */
  advance(model: ModelState, changedIds: Iterable<string>): string[] {
    const elements = model.elements;
    const changed = new Set<string>();
    const rebuild = new Set<string>();
    for (const id of changedIds) {
      // A group record: a typical's count (or a group becoming one) changes every system it crosses.
      const crossing = this.systemsOfGroup.get(id);
      if (crossing) for (const s of crossing) rebuild.add(s);
      const now = elements[id];
      // The shared index also lists runs in systems not yet walked.
      const removed = !now ? this.elementsSeen?.[id] : undefined;
      if (removed?.kind === "run_segment" || removed?.kind === "run_fitting") rebuild.add(removed.systemId);
      const nowEnd = now?.kind === "load_point" ? runEndOf(now) : null;
      const sysId = this.systemOfMember.get(id) ?? (nowEnd ? this.systemOfMember.get(nowEnd.elementId) : undefined);
      if (now?.kind === "service_catalog") {
        for (const s of this.systems.keys()) rebuild.add(s);
        continue;
      }
      const cached = sysId ? this.systems.get(sysId) : undefined;
      const totals = cached?.totals.get(id);
      if (now?.kind === "load_point" && cached && totals && !cached.coupled) {
        const before = cached.members.get(id);
        const beforeEnd = before?.kind === "load_point" ? runEndOf(before) : null;
        if (before?.kind === "load_point" && beforeEnd && nowEnd && beforeEnd.elementId === nowEnd.elementId && beforeEnd.port === nowEnd.port && before.attachedPartId === now.attachedPartId && before.groupId === now.groupId) {
          this.stats.deltas += 1;
          cached.members.set(id, now);
          for (const n of totals.setOwn(id, loadPointLoad(elements, now))) if (elements[n]?.kind !== "load_point") changed.add(n);
          continue;
        }
      }
      // A pipe whose only change is the flow derivation wrote on it: the tree is the same.
      const before = cached?.members.get(id);
      if (cached && now && before && sameShape(before, now)) {
        cached.members.set(id, now);
        continue;
      }
      if (sysId) rebuild.add(sysId);
      if ((now?.kind === "run_segment" || now?.kind === "run_fitting") && now.systemId) rebuild.add(now.systemId);
    }
    if (rebuild.size) this.runsBySystem = null;
    for (const s of rebuild) {
      const cached = this.systems.get(s);
      if (!cached) continue;
      if (cached.coupled) for (const [other, c] of this.systems) if (c.coupled) this.drop(other, changed);
      this.drop(s, changed);
    }
    this.elementsSeen = elements;
    return [...changed].sort();
  }

  private drop(systemId: string, changed: Set<string>): void {
    const cached = this.systems.get(systemId);
    if (!cached) return;
    this.stats.rebuilds += 1;
    for (const id of cached.members.keys()) {
      if (this.systemOfMember.get(id) === systemId) this.systemOfMember.delete(id);
      changed.add(id);
    }
    for (const g of cached.groupIds) {
      const set = this.systemsOfGroup.get(g);
      set?.delete(systemId);
      if (set?.size === 0) this.systemsOfGroup.delete(g);
    }
    this.systems.delete(systemId);
  }

  private system(model: ModelState, systemId: string): CachedSystem | null {
    const elements = model.elements;
    // A reader may switch snapshots without calling advance. Even if every
    // old member is unchanged, the new snapshot can contain another outfall.
    if (this.elementsSeen !== elements) {
      this.systems.clear();
      this.systemOfMember.clear();
      this.systemsOfGroup.clear();
      this.runsBySystem = null;
      this.elementsSeen = elements;
    }
    const known = this.systems.get(systemId);
    if (known) return known;
    const system = elements[systemId];
    if (system?.kind !== "mep_system" || system.domain !== "pipe") return null;
    const service = serviceOf(system.systemKind);
    if (service === null || service === "vent") return null;
    const cached: CachedSystem = { system, totals: new Map(), roots: new Set(), complete: false, members: new Map(), coupled: false, groupIds: new Set() };
    this.systems.set(systemId, cached);
    return cached;
  }

  private addComponent(elements: Elements, cached: CachedSystem, start: ElementId): void {
    const { system, members } = cached;
    const systemId = system.id;
    const warnings: PipeWarning[] = [];
    const lw = pipeLoadWalk(elements, system, start, mergePipeDesign(this.options.firm, system.design?.pipe), warnings);
    const adapter: NetworkAdapter<string> = {
      roots: () => [lw.root],
      children: (n) => lw.walk.children.get(n) ?? [],
      ownQuantities: (n) => lw.own.get(n),
      // The same factor the pipe report's walk uses, so "Carries…" and the report agree.
      edgeFactor: (c, p) => typicalEdgeFactor(elements, c, p),
    };
    const totals = IncrementalTotals.build(adapter, lw.walk.parent);
    cached.roots.add(lw.root);
    for (const id of totals.parents().keys()) cached.totals.set(id, totals);
    for (const n of lw.nodes) {
      const id = n.includes("#") ? n.slice(0, n.indexOf("#")) : n;
      const el = elements[id];
      members.set(id, el);
      this.systemOfMember.set(id, systemId);
      if (el?.kind === "part" && isHotWaterCoupler(elements, el)) cached.coupled = true;
    }
    for (const g of lw.groupIds) {
      cached.groupIds.add(g);
      let set = this.systemsOfGroup.get(g);
      if (!set) this.systemsOfGroup.set(g, (set = new Set()));
      set.add(systemId);
    }
    for (const id of lw.points.alsoRead) {
      members.set(id, elements[id]);
      if (!cached.groupIds.has(id)) this.systemOfMember.set(id, systemId);
    }
    this.stats.built += 1;
  }
}

/** Same place in the tree: only derived fields (flow) or the version moved. A group change can change a typical's edge factor. */
function sameShape(a: BimElement, b: BimElement): boolean {
  if (a.groupId !== b.groupId) return false;
  if (a.kind === "run_segment" && b.kind === "run_segment") return a.systemId === b.systemId && a.links === b.links && a.branches === b.branches && a.start === b.start && a.end === b.end && a.size === b.size;
  if (a.kind === "run_fitting" && b.kind === "run_fitting") return a.systemId === b.systemId && a.ports === b.ports && a.host === b.host;
  return false;
}

/**
 * The line the Properties panel shows on a pipe: "Carries 12 DFU · 18.4 gpm",
 * from the pipe report (the same walk), so it never disagrees with it. Null
 * when the pipe carries nothing countable (vent, a system with no loads yet).
 */
export function pipeCarriesLine(engine: PipeHydraulicsEngine, model: ModelState, elementId: string): string | null {
  const el = model.elements[elementId];
  if (el?.kind !== "run_segment") return null;
  const system = model.elements[el.systemId];
  if (system?.kind !== "mep_system") return null;
  if (system.domain === "duct") return el.flow > 0 ? `Carries ${formatQuantity("cfm", el.flow)}` : null;
  const quantity = primaryQuantity(system.systemKind);
  if (!quantity) return null;
  const h = elementHydraulics(engine, model, elementId);
  const seg = h?.segment;
  if (!seg) return el.flow > 0 ? `Carries ${formatQuantity(quantity, el.flow)}` : null;
  if ("mbh" in seg) return `Carries ${formatQuantity("mbh", seg.mbh)} · ${round1(seg.cfh)} cfh`;
  const gpm = "designGpm" in seg ? seg.designGpm : "gpm" in seg ? seg.gpm : 0;
  return `Carries ${formatQuantity(quantity, seg.fixtureUnits)}${gpm > 0 ? ` · ${round1(gpm)} gpm` : ""}`;
  return null;
}

const round1 = (v: number) => (Math.round(v * 10) / 10).toLocaleString("en-US");

