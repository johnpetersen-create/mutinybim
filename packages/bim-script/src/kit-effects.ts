import { effectLinksOf, EffectRun, type EffectHandle, type EffectLinks, type ModelState } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlacedPart } from "./kit-building";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/** What a person turns on or off: a switch or a thermostat, a panel's main, or with `position` one of its circuits. */
export interface EffectHandleRef {
  /** The placed part, or its id. */
  readonly part: string | PlacedPart;
  /** A circuit number on a panel. Absent: the part's switch or main. */
  readonly position?: number;
  /** One of the things people use on it, by the id `use.list` gives, in place of a position. */
  readonly use?: string;
}

export interface EffectStep extends EffectHandleRef {
  readonly turn: "on" | "off";
}

export interface EffectHandleInfo {
  readonly part: string;
  readonly mark: string;
  /** The circuit numbers it takes on a panel. */
  readonly positions?: readonly number[];
  /** "Circuit 3", "Main", "Switch a". */
  readonly name: string;
  /** What the circuit is for, as its description says. */
  readonly note?: string;
  /** The use that works it, for `use.play`. */
  readonly use?: string;
}

export interface EffectPart {
  readonly part: string;
  readonly mark: string;
}

export interface EffectPartState extends EffectPart {
  readonly running: boolean;
  /** False without power. A part switched off at the wall still has its supply. */
  readonly supplied: boolean;
  /** What is off above it, by name. Empty while it runs. */
  readonly because: readonly string[];
}

export interface EffectOutcome {
  /** Parts that ended up different from how the model starts. */
  readonly changed: readonly EffectPartState[];
  /** Links the model leaves open, and what to add. */
  readonly unstated: readonly string[];
}

const REF = { part: true, position: true, use: true } as const;
const REF_OPTIONS = knownOptionKeys<EffectHandleRef>(REF);
const STEP_OPTIONS = knownOptionKeys<EffectStep>({ ...REF, turn: true });

function markOf(model: ModelState, id: string): string {
  const el = model.elements[id];
  return el?.kind === "part" && el.mark ? el.mark : id;
}

const listed = (handles: readonly EffectHandle[]) => handles.map((h) => (h.positions ? `${h.name} (position ${h.positions.join(" or ")})` : h.name)).join(", ");

function handleOf({ graph, uses }: EffectLinks, model: ModelState, ref: EffectHandleRef, what: string): EffectHandle {
  const id = typeof ref.part === "string" ? ref.part : ref.part?.id;
  if (model.elements[id]?.kind !== "part") throw new ScriptRunError(`${what}: no placed part "${id}". Use the id equipment.place returns.`);
  const all = graph.handlesOf(id);
  const node = ref.use === undefined ? undefined : uses.usesOf(id).find((u) => u.id === ref.use)?.works?.node;
  const found = ref.use === undefined ? graph.handle(id, ref.position) : all.find((h) => h.node === node);
  if (found) return found;
  const mark = markOf(model, id);
  throw new ScriptRunError(all.length === 0
    ? `${what}: nothing on ${mark} turns anything on or off. The model has no circuit, switch leg or control link that starts there.${graph.unstated.length > 0 ? ` ${graph.unstated.join(" ")}` : ""}`
    : `${what}: ${mark} has ${ref.use !== undefined ? `no use "${ref.use}" that turns anything` : ref.position === undefined ? "no main or switch; name a position" : `nothing at position ${ref.position}`}. It has: ${listed(all)}.`);
}

/** What the model's own links turn on and off, the way a walk through it plays out. Nothing here edits the model. */
export const effects = {
  /** Everything a person could turn on or off, or what is on one part. */
  handles(ctx: ScriptContext, part?: string | PlacedPart): readonly EffectHandleInfo[] {
    return onCompleteWorking(ctx, "effects.handles", (model) => {
      const { graph, uses } = effectLinksOf(model.elements);
      const id = typeof part === "string" ? part : part?.id;
      const all = (id === undefined ? [...graph.handled()] : [id]).flatMap((at) => graph.handlesOf(at));
      return all.map(({ elementId, node, name, positions, note }) => {
        const use = uses.usesOf(elementId).find((u) => u.works?.node === node)?.id;
        return { part: elementId, mark: markOf(model, elementId), name, ...(positions ? { positions } : {}), ...(note ? { note } : {}), ...(use !== undefined ? { use } : {}) };
      });
    });
  },

  /** Every part that follows a switch, a breaker or a thermostat, through whatever panels and disconnects are between. */
  feeds(ctx: ScriptContext, from: EffectHandleRef): readonly EffectPart[] {
    const caller = "effects.feeds";
    assertKnownOptions(from, REF_OPTIONS, caller);
    return onCompleteWorking(ctx, caller, (model) => {
      const links = effectLinksOf(model.elements);
      return links.graph.reach(handleOf(links, model, from, caller).node).map((part) => ({ part, mark: markOf(model, part) }));
    });
  },

  /** Turn things on and off in order, and read which parts end up different and why. */
  simulate(ctx: ScriptContext, steps: readonly EffectStep[]): EffectOutcome {
    const caller = "effects.simulate";
    if (!Array.isArray(steps)) throw new ScriptRunError(`${caller} takes a list of steps, such as [{ part: panel, position: 3, turn: "off" }].`);
    return onCompleteWorking(ctx, caller, (model) => {
      const links = effectLinksOf(model.elements);
      const { graph } = links;
      const start = new EffectRun(graph);
      const run = new EffectRun(graph);
      const touched = new Set<string>();
      steps.forEach((step: EffectStep, i) => {
        const what = `${caller} step ${i + 1}`;
        assertKnownOptions(step, STEP_OPTIONS, what);
        if (step.turn !== "on" && step.turn !== "off") throw new ScriptRunError(`${what}: turn must be "on" or "off".`);
        for (const id of run.put(handleOf(links, model, step, what).node, step.turn === "on")) touched.add(id);
      });
      const state = (from: EffectRun, id: string) => [from.isRunning(id) ?? true, from.isSupplied(id)] as const;
      const changed = [...touched].flatMap((part): EffectPartState[] => {
        const [running, supplied] = state(run, part);
        const [ran, had] = state(start, part);
        return running === ran && supplied === had ? [] : [{ part, mark: markOf(model, part), running, supplied, because: run.because(part) }];
      });
      return { changed: changed.sort((a, b) => a.mark.localeCompare(b.mark, "en", { numeric: true })), unstated: graph.unstated };
    });
  },
};
