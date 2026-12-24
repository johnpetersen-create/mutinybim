import { DRIVE_USE_ID, elementsOfKind, levelValue, PartPlay, rideOn, UsableIndex, usablesOf, type Command, type InteractionLevel, type ModelState, type ParamValue, type Usable, type UseEvent } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/** Something placed in the model, or its id. */
export type UseTarget = string | { readonly id: string };

/** One thing a person walking through the model can do. */
export interface UseInfo {
  readonly element: string;
  readonly mark: string;
  /** Which of its uses, by id. */
  readonly use: string;
  /** What the prompt calls it. */
  readonly name: string;
  /** `use`: they press E at it. `stand`: they step on it. `signal`: only a signal works it. */
  readonly trigger: string;
  /** The states each use goes round, in order. */
  readonly states?: readonly string[];
  /** The value each use turns, in place of states. */
  readonly level?: { readonly min: number; readonly max: number; readonly step: number; readonly start: number; readonly unit?: string };
  readonly seconds?: number;
  readonly returnAfterSeconds?: number;
  /** The signal it answers, when that was set on the element or its type. */
  readonly hears?: string;
}

/** What using something does. A field left out stays as it is; null puts back what its type or add-on says. */
export interface UseChange {
  /** False: nobody can use it by hand, though a signal still can. */
  readonly byHand?: boolean | null;
  /** What the prompt calls it. */
  readonly name?: string | null;
  /** How long it takes to move, 0 to 60. */
  readonly seconds?: number | null;
  /** It goes back by itself this long after it is used, 0 to 600 seconds. */
  readonly returnAfterSeconds?: number | null;
  /** Using it also works everything that answers this signal. */
  readonly sends?: string | null;
  /** It moves when something that sends this signal is used. */
  readonly hears?: string | null;
}

export interface UseStep {
  readonly element: UseTarget;
  /** Which of its uses. Needed only when it has several. */
  readonly use?: string;
  /** The state to go to by name, or the level to turn to. Absent: the next one. */
  readonly to?: string | number;
  /** Seconds to let pass after it. */
  readonly wait?: number;
}

export interface UseOutcome {
  /** Everything that was used, moved by a signal or went back by itself, in order. */
  readonly events: readonly UseEvent[];
  /** What no longer stands where the model has it. */
  readonly changed: readonly { readonly element: string; readonly use: string; readonly value: number; readonly state?: string }[];
}

/** How a placed part goes along with something else that moves. null puts back what its type or its place says. */
export interface RideChange {
  /** What it moves with, in place of the thing it is put on. */
  readonly on?: UseTarget | null;
  /** The moving piece all of it goes with: "leaf", "leaf_2", "section_1" from the floor on a door, or a body's id on a part. */
  readonly piece?: string | null;
  /** True: it never goes along with anything. */
  readonly stays?: boolean | null;
}

const RIDE_OPTIONS = knownOptionKeys<RideChange>({ on: true, piece: true, stays: true });
const CHANGE = { byHand: "use.by_hand", name: "use.name", seconds: "use.seconds", returnAfterSeconds: "use.return_after_seconds", sends: "use.sends", hears: "use.hears" } as const satisfies Record<keyof UseChange, string>;
const CHANGE_OPTIONS = knownOptionKeys<UseChange>({ byHand: true, name: true, seconds: true, returnAfterSeconds: true, sends: true, hears: true });
const STEP_OPTIONS = knownOptionKeys<UseStep>({ element: true, use: true, to: true, wait: true });

const idOf = (target: UseTarget): string => (typeof target === "string" ? target : target.id);

function known(model: ModelState, target: UseTarget, what: string): string {
  const id = idOf(target);
  if (!model.elements[id]) throw new ScriptRunError(`${what}: there is no element "${id}" in this model.`);
  return id;
}

function markOf(model: ModelState, id: string): string {
  const el = model.elements[id];
  return el && "mark" in el && typeof el.mark === "string" && el.mark ? el.mark : id;
}

function info(model: ModelState, element: string, use: Usable): UseInfo {
  const level: InteractionLevel | undefined = use.level;
  return {
    element, mark: markOf(model, element), use: use.id, name: use.name, trigger: use.trigger,
    ...(use.states ? { states: use.states.map((s) => s.name) } : {}),
    ...(level ? { level: { min: level.min, max: level.max, step: level.step, start: level.start, ...(level.unit ? { unit: level.unit } : {}) } } : {}),
    ...(use.seconds !== undefined ? { seconds: use.seconds } : {}),
    ...(use.returnAfterSeconds !== undefined ? { returnAfterSeconds: use.returnAfterSeconds } : {}),
    ...(use.hears !== undefined ? { hears: use.hears } : {}),
  };
}

function goalOf(use: Usable, to: string | number | undefined, what: string): number | undefined {
  if (to === undefined) return undefined;
  if (use.level) {
    if (typeof to !== "number" || !Number.isFinite(to)) throw new ScriptRunError(`${what}: ${use.name} turns from ${use.level.min} to ${use.level.max}, so "to" is a number.`);
    return levelValue(use.level, to);
  }
  const at = use.states?.findIndex((s) => s.name === to) ?? -1;
  if (at < 0) throw new ScriptRunError(`${what}: ${use.name} has no state "${to}". It has: ${use.states?.map((s) => s.name).join(", ") || "none"}.`);
  return at;
}

/** What people can use while walking through the model, and what using it does. */
export const use = {
  /** Everything a person can use, or what is on one element: doors, parts with interactions, and whatever other add-ons offer. */
  list(ctx: ScriptContext, element?: UseTarget): readonly UseInfo[] {
    return onCompleteWorking(ctx, "use.list", (model) => {
      if (element !== undefined) {
        const id = known(model, element, "use.list");
        return usablesOf(model.elements, id).map((u) => info(model, id, u));
      }
      const index = new UsableIndex();
      index.read(model.elements);
      return [...index.ids()].flatMap((id) => index.usesOf(id).map((u) => info(model, id, u)));
    });
  },

  /** Change what using something does: a door, a part, or every door of an element type. An element's own setting wins over its type's. */
  set(ctx: ScriptContext, target: UseTarget, change: UseChange): void {
    const caller = "use.set";
    assertKnownOptions(change, CHANGE_OPTIONS, caller);
    const values: Record<string, ParamValue | null> = {};
    for (const [field, key] of Object.entries(CHANGE)) {
      const value = change[field as keyof typeof CHANGE]; // The keys of CHANGE are UseChange's own.
      if (value !== undefined) values[key] = value;
    }
    if (Object.keys(values).length === 0) throw new ScriptRunError(`${caller}: name something to change, such as { returnAfterSeconds: 5 }.`);
    const command: Command = { type: "set_element_values", elementIds: [idOf(target)], values };
    ctx.edit(command);
  },

  /**
   * Make a placed part go along when something else moves, or stop it: the hardware on a door, a sign on a gate.
   * Every part of a type is told with `PartBuilder.rides`; this is for the one that differs.
   */
  ride(ctx: ScriptContext, part: UseTarget, change: RideChange): void {
    const caller = "use.ride";
    assertKnownOptions(change, RIDE_OPTIONS, caller);
    const { on, piece, stays } = change;
    if (on === undefined && piece === undefined && stays === undefined) throw new ScriptRunError(`${caller}: say what it goes along with, such as { on: door }, or { stays: true }.`);
    if (stays === true && (on || piece)) throw new ScriptRunError(`${caller}: it goes along with something or it stays, not both.`);
    const values: Record<string, ParamValue | null> = {
      ...(on !== undefined ? { "use.rides_on": on === null ? null : idOf(on) } : {}),
      ...(piece !== undefined ? { "use.rides_piece": piece } : {}),
      ...(stays !== undefined ? { "use.rides": stays === true ? false : null } : {}),
    };
    ctx.edit({ type: "set_element_values", elementIds: [idOf(part)], values });
  },

  /** The parts that go along when this moves, by what their types, their own settings and the add-ons say. */
  riders(ctx: ScriptContext, element: UseTarget): readonly { readonly element: string; readonly mark: string }[] {
    return onCompleteWorking(ctx, "use.riders", (model) => {
      const id = known(model, element, "use.riders");
      return elementsOfKind(model.elements, "part").filter((part) => rideOn(model.elements, id, part.id) !== null).map((part) => ({ element: part.id, mark: markOf(model, part.id) }));
    });
  },

  /** Use things in order, the way people walking would, and read what happened. It never edits the model. */
  play(ctx: ScriptContext, steps: readonly UseStep[]): UseOutcome {
    const caller = "use.play";
    if (!Array.isArray(steps)) throw new ScriptRunError(`${caller} takes a list of steps, such as [{ element: door }].`);
    return onCompleteWorking(ctx, caller, (model) => {
      const index = new UsableIndex();
      index.read(model.elements);
      const events: UseEvent[] = [];
      const play = new PartPlay((id) => {
        const el = model.elements[id];
        const type = el?.kind === "part" ? model.elements[el.typeId] : undefined;
        const uses = index.usesOf(id);
        if (el?.kind === "part" && type?.kind === "part_type") return { definition: type.definition, values: el.values, uses };
        return uses.length > 0 ? { uses, values: {} } : null;
      }, () => index.ids(), (event) => events.push(event));
      steps.forEach((step: UseStep, i) => {
        const what = `${caller} step ${i + 1}`;
        assertKnownOptions(step, STEP_OPTIONS, what);
        const id = known(model, step.element, what);
        const able = index.usesOf(id).filter((u) => u.trigger !== "signal");
        const chosen = step.use === undefined ? (able.length === 1 ? able[0] : undefined) : able.find((u) => u.id === step.use);
        if (!chosen) {
          throw new ScriptRunError(able.length === 0
            ? `${what}: there is nothing a person can use on ${markOf(model, id)}.`
            : `${what}: ${markOf(model, id)} has ${step.use === undefined ? "several things to use; name one with use" : `no use "${step.use}"`}. It has: ${able.map((u) => u.id).join(", ")}.`);
        }
        if (chosen.id === DRIVE_USE_ID) throw new ScriptRunError(`${what}: getting on ${chosen.name} to drive it needs a person in a walk, so it can't be tried here.`);
        play.use(id, chosen.id, goalOf(chosen, step.to, what) ?? (chosen.level ? undefined : chosen.trigger === "stand" ? 1 : undefined));
        const wait = step.wait ?? 0;
        if (!Number.isFinite(wait) || wait < 0 || wait > 3600) throw new ScriptRunError(`${what}: wait is 0 to 3600 seconds.`);
        // A frame at a time, so what goes back by itself starts when it would in a walk.
        for (let left = wait; left > 1e-9; left -= 0.1) play.step(Math.min(0.1, left));
      });
      return {
        events,
        changed: play.states().map(({ element, use: useId, value }) => {
          const state = index.usesOf(element).find((u) => u.id === useId)?.states?.[value]?.name;
          return { element, use: useId, value, ...(state !== undefined ? { state } : {}) };
        }),
      };
    });
  },
};
