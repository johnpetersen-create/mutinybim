import { canonicalJson } from "./canonical";
import { finish, refuse, type ExecuteResult } from "./command-core";
import { TrackedReader } from "./model";
import type { PortRef } from "./routing/types";
import { draftElements } from "./store";
import { asElementId, type BimElement, type Connection, type ElementId, type ModelState } from "./types";

/**
 * Discard a branch's changes to given elements (#1335): each goes back to
 * the parent's record at the branch base. Created on the branch (absent at the
 * base) → removed; deleted on the branch → put back with its original id;
 * edited → the parent's record. Run links come back consistent: a restored segment,
 * fitting or part is re-attached to what it was connected to on the parent (the
 * other side's link is set back), a link the branch made to a discarded
 * element is cleared on the other side, and the model's connections touching
 * them return to the parent's. A link or connection that can't be put back refuses
 * the whole command, naming why. Locks refuse as for any edit.
 *
 * The base is never the client's: the model server reads the parent at the branch
 * base for exactly these ids and hands it in (`CommandContext.branchBase`), as
 * it does a merge's records. On Main there is no base, so the command is refused.
 */

/** The parent's records and connections at a branch's base, for the ids a discard names: what the server supplies. */
export interface BranchBase {
  /** Absent when the parent is Main. */
  readonly parentBranchId?: string;
  /** The parent revision at the branch base. */
  readonly revision: number;
  /** Each id asked for, as it was on Main at the base (null: not on the parent then). */
  readonly elements: Readonly<Record<string, BimElement | null>>;
  /** The parent's connections at the base that touch any of those ids. */
  readonly connections: readonly Connection[];
}

export interface DiscardBranchChangesCommand {
  readonly type: "discard_branch_changes";
  readonly ids: readonly string[];
  readonly reason?: string;
}

/** Said when the command runs where no branch base is known: on Main, or a server that doesn't supply one. */
export const DISCARD_ON_MAIN = "Discarding changes works only on a branch: it takes elements back to the parent's version at the branch's start. This is Main, or this model server doesn't read a branch's base yet.";

/** A record as content: the version counter and when fields were authored don't make two records different. */
function sameRecord(a: BimElement, b: BimElement): boolean {
  const strip = (el: BimElement) => ({ ...el, version: 0, authoredRev: {} });
  return canonicalJson(strip(a)) === canonicalJson(strip(b));
}

type Rec = Record<string, unknown>;

/** The link at one port of a run element or part (part connectors, segment ends, fitting ports), or undefined. */
function linkAt(el: BimElement, port: string): PortRef | undefined {
  const r = el as unknown as Rec;
  if (el.kind === "part") return (r.links as Record<string, PortRef> | undefined)?.[port];
  if (el.kind === "run_segment") return port === "start" || port === "end" ? (r.links as { start?: PortRef; end?: PortRef } | undefined)?.[port] : undefined;
  if (el.kind === "run_fitting") return (r.ports as { id: string; link?: PortRef }[] | undefined)?.find((p) => p.id === port)?.link;
  return undefined;
}

/** The record with the link at `port` set (or cleared). */
function withLinkAt(el: BimElement, port: string, link: PortRef | undefined): BimElement {
  const r = el as unknown as Rec;
  if (el.kind === "part") {
    const links = { ...((r.links as Record<string, PortRef> | undefined) ?? {}) };
    if (link) links[port] = link;
    else delete links[port];
    return { ...el, links } as unknown as BimElement;
  }
  if (el.kind === "run_segment") {
    const links = { ...((r.links as Rec | undefined) ?? {}) };
    if (link) links[port] = link;
    else delete links[port];
    return { ...el, links } as unknown as BimElement;
  }
  if (el.kind === "run_fitting") {
    const ports = ((r.ports as { id: string; link?: PortRef }[] | undefined) ?? []).map((p) => {
      if (p.id !== port) return p;
      const { link: _old, ...rest } = p;
      return link ? { ...rest, link } : rest;
    });
    return { ...el, ports } as unknown as BimElement;
  }
  return el;
}

/** Every linked port of a record: port → the other side. */
function linksOf(el: BimElement | undefined): Map<string, PortRef> {
  const out = new Map<string, PortRef>();
  if (!el) return out;
  const r = el as unknown as Rec;
  if (el.kind === "part") for (const [port, link] of Object.entries((r.links as Record<string, PortRef> | undefined) ?? {})) out.set(port, link);
  if (el.kind === "run_segment") {
    const links = (r.links as { start?: PortRef; end?: PortRef } | undefined) ?? {};
    if (links.start) out.set("start", links.start);
    if (links.end) out.set("end", links.end);
  }
  if (el.kind === "run_fitting") for (const p of (r.ports as { id: string; link?: PortRef }[] | undefined) ?? []) if (p.link) out.set(p.id, p.link);
  return out;
}

/** The segment a hosted fitting (tap, tee, wye, accessory) sits on, or undefined. */
function hostOf(el: BimElement | undefined): string | undefined {
  return el?.kind === "run_fitting" ? ((el as unknown as Rec).host as { segmentId?: string } | undefined)?.segmentId : undefined;
}

function hostedOn(el: BimElement): readonly string[] {
  return el.kind === "run_segment" ? (((el as unknown as Rec).branches as string[] | undefined) ?? []) : [];
}

function withHosted(el: BimElement, branches: readonly string[]): BimElement {
  return { ...el, branches: [...branches] } as unknown as BimElement;
}

const sameRef = (a: PortRef | undefined, b: PortRef | undefined) => a?.elementId === b?.elementId && a?.port === b?.port;

export function discardBranchChanges(model: ModelState, command: DiscardBranchChangesCommand, context: { readonly branchBase?: BranchBase }): ExecuteResult {
  const base = context.branchBase;
  if (!base) refuse("invalid_value", DISCARD_ON_MAIN);
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const ids = [...new Set(command.ids)].map(asElementId);
  const parent = base.parentBranchId ? `parent branch ${base.parentBranchId}` : "Main";
  // Connections live outside element records. Account for a joint changing
  // by itself, including one whose id was reused for different endpoints.
  const selected = new Set(ids);
  const touches = (c: Connection) => selected.has(c.a.elementId) || selected.has(c.b.elementId);
  const missing = new Map(base.connections.filter(touches).map((c) => [c.id, c] as const));
  const removedConnections: Connection[] = [];
  for (const c of model.connections) {
    const prior = missing.get(c.id);
    if (!touches(c)) {
      if (prior) refuse("invalid_value", `Connection ${c.id} now joins ${c.a.elementId} and ${c.b.elementId}. Include those elements to restore it.`, [c.a.elementId, c.b.elementId]);
      continue;
    }
    if (prior && canonicalJson(prior) === canonicalJson(c)) missing.delete(c.id);
    else removedConnections.push(c);
  }
  const addedConnections = [...missing.values()];
  const rewired = new Set([...removedConnections, ...addedConnections].flatMap((c) => [c.a.elementId, c.b.elementId]));
  const discarded = new Set<string>();
  const restored: ElementId[] = [];
  const removed: ElementId[] = [];
  for (const id of ids) {
    if (!(id in base.elements)) refuse("invalid_value", `The model server didn't read ${id} at the branch's start; preview the discard again.`, [id]);
    const was = base.elements[id] ?? null;
    const now = reader.find(id);
    if (!was && !now) refuse("element_not_found", `${id} exists neither on this branch nor on ${parent}, so there is nothing to discard.`, [id]);
    if (was && now && sameRecord(was, now)) {
      if (!rewired.has(id)) continue;
      // Keep the current authoring metadata. A changed link still requires
      // checking this record's lock in finish().
      working[id] = { ...now };
      discarded.add(id);
      continue;
    }
    discarded.add(id);
    if (was) {
      working[id] = was;
      restored.push(id);
    } else {
      delete working[id];
      removed.push(id);
    }
  }
  if (discarded.size === 0) refuse("invalid_value", `${ids.length === 1 ? `${ids[0]} is` : "These elements are"} already as on ${parent} at the branch's start; nothing to discard.`, ids);

  const touched = new Set<ElementId>(discarded as Set<ElementId>);
  const other = (id: string): BimElement | undefined => {
    reader.find(asElementId(id));
    return working[id];
  };
  // Links the branch made from a discarded element: clear the other side when it still points back.
  for (const id of discarded) {
    const before = linksOf(model.elements[id]);
    const after = linksOf(working[id]);
    for (const [port, link] of before) {
      if (sameRef(after.get(port), link) || discarded.has(link.elementId)) continue;
      const t = other(link.elementId);
      if (t && sameRef(linkAt(t, link.port), { elementId: asElementId(id), port })) {
        working[link.elementId] = withLinkAt(t, link.port, undefined);
        touched.add(asElementId(link.elementId));
      }
    }
    const oldHost = hostOf(model.elements[id]);
    const newHost = hostOf(working[id]);
    if (oldHost && oldHost !== newHost && !discarded.has(oldHost)) {
      const s = other(oldHost);
      if (s && hostedOn(s).includes(id)) {
        working[oldHost] = withHosted(s, hostedOn(s).filter((f) => f !== id));
        touched.add(asElementId(oldHost));
      }
    }
  }
  // Links the parent had from a restored element: re-attach the other side, or say why it can't be.
  for (const id of restored) {
    for (const [port, link] of linksOf(working[id])) {
      const t = other(link.elementId);
      if (!t) refuse("invalid_value", `On ${parent}, ${id} (${port}) was connected to ${link.elementId}, which isn't on this branch; discard ${link.elementId} too, or keep ${id}.`, [asElementId(id), asElementId(link.elementId)]);
      const back = linkAt(t, link.port);
      if (sameRef(back, { elementId: asElementId(id), port })) continue;
      if (back && back.elementId !== id && working[back.elementId] && !discarded.has(link.elementId)) {
        refuse("invalid_value", `${link.elementId} (${link.port}) is connected to ${back.elementId} on this branch, so ${id} can't be re-attached there; discard ${back.elementId} too.`, [asElementId(id), asElementId(link.elementId), asElementId(back.elementId)]);
      }
      if (discarded.has(link.elementId)) {
        refuse("invalid_value", `${id} (${port}) and ${link.elementId} (${link.port}) don't link back to each other at the branch's start, so they can't be restored together.`, [asElementId(id), asElementId(link.elementId)]);
      }
      working[link.elementId] = withLinkAt(t, link.port, { elementId: asElementId(id), port });
      touched.add(asElementId(link.elementId));
    }
    const host = hostOf(working[id]);
    if (host) {
      const s = other(host);
      if (!s) refuse("invalid_value", `On ${parent}, ${id} sat on ${host}, which isn't on this branch; discard ${host} too, or keep ${id}.`, [asElementId(id), asElementId(host)]);
      if (!hostedOn(s).includes(id)) {
        if (discarded.has(host)) refuse("invalid_value", `${id} and ${host} don't host each other at the branch's start, so they can't be restored together.`, [asElementId(id), asElementId(host)]);
        working[host] = withHosted(s, [...hostedOn(s), id]);
        touched.add(asElementId(host));
      }
    }
    for (const fitting of hostedOn(working[id]!)) {
      if (!other(fitting)) refuse("invalid_value", `On ${parent}, ${fitting} sat on ${id}, and it isn't on this branch; discard ${fitting} too, or keep ${id}.`, [asElementId(id), asElementId(fitting)]);
    }
  }

  const removedIds = new Set(removedConnections.map((c) => c.id));
  const inUse = new Map<string, string>();
  for (const c of model.connections) {
    if (removedIds.has(c.id)) continue;
    inUse.set(`${c.a.elementId}|${c.a.end}`, c.id);
    inUse.set(`${c.b.elementId}|${c.b.end}`, c.id);
  }
  for (const c of addedConnections) {
    for (const end of [c.a, c.b]) {
      if (!working[end.elementId]) refuse("invalid_value", `Connection ${c.id} on ${parent} joins ${c.a.elementId} and ${c.b.elementId}, and ${end.elementId} isn't on this branch; discard it too, or keep the others.`, [end.elementId]);
      const holder = inUse.get(`${end.elementId}|${end.end}`);
      if (holder) refuse("invalid_value", `${end.elementId} (${end.end}) is joined by ${holder} on this branch, so ${parent}'s connection ${c.id} can't be put back; discard what ${holder} joins too.`, [end.elementId]);
    }
  }

  const result = finish(reader, working, touched, [], () => [], { removedIds: removed, restoredIds: restored, removedConnections, addedConnections });
  if (!result.ok) return result;
  const words = command.reason ? `: ${command.reason}` : "";
  return { ...result, summary: [...(result.summary ?? []), `Discarded this branch's changes to ${discarded.size} element${discarded.size === 1 ? "" : "s"} (back to ${parent} at Rev ${base.revision})${words}`] };
}
