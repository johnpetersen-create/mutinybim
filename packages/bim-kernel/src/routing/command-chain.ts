import { QUERY_READ, storyReadOn, type StoryRead } from "../story-reads";
import { directEdits, directTouchedIdsOf, refuse, type AuthoredWrite, type CommandError, type ExecuteOk, type ExecuteResult, type IntentPredicate } from "../command-core";
import type { KernelErrorCode } from "../model";
import type { Connection, ElementId, ModelState } from "../types";
import type { Command } from "../commands";

type Execute = (model: ModelState, command: Command) => ExecuteResult;

/** A step's refusal code as this edit's own (commit-level codes never come out of a dry step). */
export const stepCode = (code: CommandError["code"]): KernelErrorCode => (code === "conflict" || code === "stale_base" || code === "forbidden" ? "unsupported_geometry" : code);

const connectionKey = (c: Connection) => `${c.a.elementId}:${c.a.end}|${c.b.elementId}:${c.b.end}`;
const intentKey = (i: IntentPredicate) => (i.kind === "tap_at" ? `tap_at:${i.tapId}` : `field:${i.elementId}:${i.field}`);

/** Steps run one after another on the result of the ones before; the result is the union, as one command's. */
export class Chain {
  current: ModelState;
  private readonly changed = new Set<ElementId>();
  private readonly direct = new Set<ElementId>();
  private readonly removed = new Set<ElementId>();
  private readonly removedConnections = new Map<string, Connection>();
  private readonly addedConnections = new Map<string, Connection>();
  private readonly resolvedStoreys: StoryRead[] = [];
  private readonly readSet: Record<string, number> = {};
  private readonly authored = new Map<string, AuthoredWrite>();
  private readonly intents = new Map<string, IntentPredicate>();
  private openIssues: ExecuteOk["openIssues"];

  constructor(
    private readonly start: ModelState,
    private readonly exec: Execute,
  ) {
    this.current = start;
  }

  /** Try a step; on refusal nothing is kept and the result says why. */
  attempt(command: Command): ExecuteResult {
    const r = this.exec(this.current, command);
    if (r.ok) this.keep(r);
    return r;
  }

  /** A step that must succeed; its refusal is the whole edit's. */
  run(command: Command, what: string): ExecuteOk {
    const r = this.attempt(command);
    if (!r.ok) refuse(stepCode(r.error.code), `${what}: ${r.error.message}`, r.error.elementIds);
    return r;
  }

  /** A step that isn't a command of its own (the edit's own change after its commands); it must succeed. */
  step(work: (model: ModelState) => ExecuteResult, what: string): ExecuteOk {
    const r = work(this.current);
    if (!r.ok) refuse(stepCode(r.error.code), `${what}: ${r.error.message}`, r.error.elementIds);
    this.keep(r);
    return r;
  }

  private keep(r: ExecuteOk) {
    this.current = r.model;
    this.openIssues = r.openIssues;
    for (const id of r.changedIds) this.changed.add(id);
    for (const id of directTouchedIdsOf(r)) this.direct.add(id);
    for (const id of r.removedIds) this.removed.add(id);
    for (const c of r.removedConnections) this.removedConnections.set(connectionKey(c), c);
    for (const c of r.addedConnections) this.addedConnections.set(connectionKey(c), c);
    if (r.resolvedStoreys) this.resolvedStoreys.push(...r.resolvedStoreys);
    for (const [id, version] of Object.entries(r.readSet)) {
      const before = this.start.elements[id];
      if (version === QUERY_READ) this.readSet[storyReadOn(this.start, id) ?? id] = version;
      else if (before && this.readSet[id] === undefined) this.readSet[id] = Math.min(before.version, version);
    }
    for (const a of r.authored) this.authored.set(`${a.elementId}\u0000${a.field}`, a);
    for (const p of r.intents) this.intents.set(intentKey(p), p);
  }

  result(summary: string): ExecuteOk {
    const elements = this.current.elements;
    return {
      ok: true,
      model: this.current,
      changedIds: [...this.changed].filter((id) => elements[id] !== undefined),
      removedIds: [...this.removed].filter((id) => elements[id] === undefined && this.start.elements[id] !== undefined),
      removedConnections: [...this.removedConnections.values()],
      addedConnections: [...this.addedConnections.values()],
      readSet: this.readSet,
      ...(this.resolvedStoreys.length ? { resolvedStoreys: this.resolvedStoreys } : {}),
      authored: [...this.authored.values()],
      intents: [...this.intents.values()],
      [directEdits]: [...this.direct].filter((id) => elements[id] !== undefined || this.start.elements[id] !== undefined),
      summary: [summary],
      ...(this.openIssues && this.openIssues.length > 0 ? { openIssues: this.openIssues } : {}),
    };
  }
}
