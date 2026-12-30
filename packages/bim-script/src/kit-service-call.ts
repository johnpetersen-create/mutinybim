// SPDX-License-Identifier: Apache-2.0
import { bindWalkGame, carryRefusal, carryRefusalText, elementsOfKind, leanAgainst, leanOf, leanProblemText, sha256HexOf, tripsFor, unitSystemOf, type ModelState, type PartTypeDefinition, type WalkGame } from "@permitzip/bim-kernel";
import { elementName } from "@permitzip/bim-lint";
import type { UseMoveAnswer } from "@permitzip/bim-moves";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { equipment, type PlacedPart, type PlanPoint } from "./kit-building";
import type { GameCarriesSpec, GameItemSpec, GameObjectiveSpec, GamePenaltySpec, GameRuleSpec, GameSpec, GameStopSpec, GameWaySpec } from "./kit-games";
import { uses, type UseCheckSpec } from "./kit-move";
import { parts } from "./kit-parts";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/**
 * `games.serviceCall`: someone comes to work on a real design. They start at
 * their vehicle, carry what one person can, and find out for themselves
 * whether they can get there and do it. What stops them is measured here,
 * with the same checks a script asks (`checks.uses`, `games.lean`), and comes
 * back as a list to fix the design from. Rerun the same view only when no
 * existing part is claimed as an earlier generated prop without provenance.
 */

type Part = string | PlacedPart;
interface On { readonly level?: string }

/** Something that lies by the vehicle, to be carried. */
export interface ServiceThing {
  /** What people call it. Steps bring it by this name. */
  readonly name: string;
  /** A ladder this long. */
  readonly ladder?: Measure;
  /** A part type to put there. Default: a tool bag. */
  readonly type?: string;
  /** A placed part, where it already is: a ladder kept in the shed. */
  readonly part?: Part;
  /** Where it lies. Default: beside the vehicle, in a row, or where a placed part stands. For one lying down, say its middle. */
  readonly at?: PlanPoint & On;
  /** Default: as its type says, or 2 for a ladder and 1 for anything else. 0: on the belt. */
  readonly hands?: number;
  /** Default: as its type says. */
  readonly kg?: number;
}

/** One answer to a question. */
export interface ServiceChoice {
  /** In a few words: "Replace the fan motor". */
  readonly says: string;
  /** Exactly one is. */
  readonly right?: boolean;
  /** What whoever picks it reads: why it is right, or isn't. */
  readonly because?: string;
}

/** One thing to do. Each opens when the one before it is done. */
export type ServiceStep =
  /** Use something on a placed part: a cover, a drawer, a display. Measured first: when it can't be opened all the way, nobody can do it. */
  | { readonly label: string; readonly open: Part; /** Default: the only one people work. */ readonly use?: string; /** The state to leave it in. Default: its last, or its first when it is in the last. Nothing short of it counts. A dial has none: turning it counts. */ readonly state?: string; /** Where they stand to do it, to be checked too. */ readonly stand?: PlanPoint }
  /** Bring one of the things to a place. */
  | { readonly label: string; readonly bring: string; readonly to: PlanPoint & On; readonly height?: Measure }
  /** Take a placed part back to the vehicle: the old one. */
  | { readonly label: string; readonly take: Part; readonly name?: string; readonly hands?: number; readonly kg?: number }
  | { readonly label: string; readonly go: PlanPoint & On; readonly radius?: Measure }
  /** Look at what is there and decide. A board with the answers stands at `at`, its front to its own south unless it is turned. */
  | { readonly label: string; readonly decide: readonly ServiceChoice[]; readonly at: PlanPoint & On; readonly turnDeg?: number };

/** One way to get it done. */
export interface ServiceWay {
  /** As the end of the game compares them: "On the roof", "From the control inside". Only what you say here is said of cost. */
  readonly label: string;
  readonly steps: readonly ServiceStep[];
  /** What should come along, by name. It only counts the trips to plan for: people can leave it behind and still finish. Add a "bring" step for what they must have there. Default: what its steps bring. */
  readonly needs?: readonly string[];
}

export interface ServiceCallSpec {
  /** The 3D view that holds the game. Default: made from the name. Existing claimed props must be reviewed and explicitly cleaned up before rerun; choose another name for a new game. */
  readonly id?: string;
  readonly name: string;
  readonly title?: string;
  readonly intro?: string;
  /** Where the vehicle stands: people begin there, and what they carry lies there. */
  readonly from: PlanPoint & { readonly level: string; /** How much ground counts as there. Default 3 m. */ readonly radius?: Measure };
  readonly things?: readonly ServiceThing[];
  /** What one person carries at once. Default: two hands and 23 kg (50 lb). */
  readonly carries?: GameCarriesSpec;
  /** One is enough to win. */
  readonly ways: readonly ServiceWay[];
  /** What a wrong decision costs. Default 5. */
  readonly wrongPoints?: number;
  readonly timeLimitSeconds?: number;
}

/** Something the design keeps people from doing. */
export interface ServiceStop {
  /** One sentence, with both measurements in it. Compare exact `needsMm` / `hasMm` rather than rounding this text into a decision. */
  readonly says: string;
  readonly part: string;
  /** Absent: it can't be carried, or doesn't reach. */
  readonly use?: string;
  /** What is in the way. */
  readonly elementIds: readonly string[];
  /** Exact required and available distances in millimetres. */
  readonly needsMm?: number;
  readonly hasMm?: number;
  /** The steps nobody can do because of it, by label. */
  readonly steps: readonly string[];
}

export interface ServiceCall {
  /** The 3D view with the game. */
  readonly view: string;
  /** What will stop them, measured on the complete current model before this game is authored or updated. Empty: nothing measured does. The way there is not measured. */
  readonly stops: readonly ServiceStop[];
  /** What nobody could measure, and why. Neither passed nor failed; consumers reporting a proven use should preserve each unknown reason. */
  readonly notChecked: readonly ServiceStop[];
  readonly ways: readonly {
    readonly label: string;
    /** false: something on it was measured, and can't be done. null: not proven (not permission to perform an action); its `game.stops` entry has `checked: false` and exploratory game play intentionally does not block it. Consumers reporting a proven use should require `possible === true`, preserve unknown reasons, and separately check travel/access as needed; this is not a design sign-off. */
    readonly possible: boolean | null;
    /** The names of what goes on each trip from the vehicle. */
    readonly trips: readonly (readonly string[])[];
  }[];
}

type StepKind = "open" | "bring" | "take" | "go" | "decide";
const CALL_OPTIONS = knownOptionKeys<ServiceCallSpec>({ id: true, name: true, title: true, intro: true, from: true, things: true, carries: true, ways: true, wrongPoints: true, timeLimitSeconds: true });
const FROM_OPTIONS = knownOptionKeys<ServiceCallSpec["from"]>({ x: true, y: true, level: true, radius: true });
const AT_OPTIONS = knownOptionKeys<PlanPoint & On>({ x: true, y: true, level: true });
const THING_OPTIONS = knownOptionKeys<ServiceThing>({ name: true, ladder: true, type: true, part: true, at: true, hands: true, kg: true });
const WAY_OPTIONS = knownOptionKeys<ServiceWay>({ label: true, steps: true, needs: true });
const CHOICE_OPTIONS = knownOptionKeys<ServiceChoice>({ says: true, right: true, because: true });
const STEP_OPTIONS: Readonly<Record<StepKind, ReadonlySet<string>>> = {
  open: new Set(["label", "open", "use", "state", "stand"]),
  bring: new Set(["label", "bring", "to", "height"]),
  take: new Set(["label", "take", "name", "hands", "kg"]),
  go: new Set(["label", "go", "radius"]),
  decide: new Set(["label", "decide", "at", "turnDeg"]),
};

const ME = "mechanic", FROM = "vehicle", FROM_RADIUS_MM = 3000;
const LADDER_WIDE_MM = 450, ROW_MM = 700, MAX_CHOICES = 6;
const BAG_TYPE = "games.tool-bag";
const mm = (value: number): Measure => measure("length", value, "mm");
const idOf = (part: Part): string => (typeof part === "string" ? part : part.id);
const kindOf = (step: ServiceStep): StepKind | undefined => (Object.keys(STEP_OPTIONS) as StepKind[]).find((kind) => kind in step);

function pointMm(at: PlanPoint, what: string): { readonly x: number; readonly y: number } {
  const lengths = [at?.x, at?.y];
  if (!lengths.every((v) => typeof v === "object" && v.kind === "length")) throw new ScriptRunError(`${what} must be a place: { x: units.ft(10), y: units.ft(4) }.`);
  return { x: measureIn(at.x, "mm"), y: measureIn(at.y, "mm") };
}

function bag(): PartTypeDefinition {
  const made = parts.part("Tool bag", { type: "18 in", category: "generic" });
  made.box({ length: mm(450), width: mm(230), height: mm(260) }, { id: "bag", material: "#8a5a2b" });
  made.box({ length: mm(300), width: mm(30), height: mm(30) }, { base: mm(330), id: "handle", material: "#2b2b2b" });
  for (const [i, x] of [-135, 135].entries()) made.box({ length: mm(30), width: mm(30), height: mm(70) }, { x: mm(x), base: mm(260), id: `strap_${i}`, material: "#2b2b2b" });
  return made.build();
}

/** Rails and rungs, standing straight up. */
function ladder(length: number): PartTypeDefinition {
  const made = parts.part("Ladder", { type: `${Math.round(length / 304.8)} ft`, category: "generic" });
  for (const [i, x] of [-1, 1].entries()) made.box({ length: mm(30), width: mm(75), height: mm(length) }, { x: mm(x * (LADDER_WIDE_MM / 2 - 15)), id: `rail_${i}`, material: "#c9ccd1" });
  for (let z = 300, i = 0; z < length - 100; z += 305, i++) made.box({ length: mm(LADDER_WIDE_MM - 60), width: mm(35), height: mm(30) }, { base: mm(z), id: `rung_${i}`, material: "#c9ccd1" });
  made.leans({ length: mm(length) });
  // About what an aluminum one weighs.
  made.load({ massKg: Math.round(length * 0.0032) });
  return made.build();
}

/** On two lines when it is long, as near the middle as a space allows. */
function linesOf(says: string): readonly string[] {
  if (says.length <= 18) return [says];
  const spaces = [...says.matchAll(/ /g)].map(({ index }) => index);
  const cut = spaces.reduce<number | null>((best, i) => (best === null || Math.abs(i - says.length / 2) < Math.abs(best - says.length / 2) ? i : best), null);
  return cut === null ? [says] : [says.slice(0, cut), says.slice(cut + 1)];
}

const BUTTON = { wide: 340, high: 90, color: "#2f6fb2" } as const;
/** The answer's words, painted on the side of its button people face. Three pixels to a millimetre. */
function buttonPaint(says: string) {
  const width = BUTTON.wide * 3, height = BUTTON.high * 3, lines = linesOf(says), longest = Math.max(...lines.map((l) => l.length));
  const size = Math.min(lines.length > 1 ? 92 : 110, Math.floor((width - 60) / (longest * 0.58)));
  return { width, height, marks: lines.map((text, i) => ({ kind: "text" as const, text: text.slice(0, 80), x: width / 2, y: height / 2 + (i - (lines.length - 1) / 2) * size * 1.2, height: size, bold: true, fill: "#ffffff" })) };
}

/** A post with one button for each answer, one above the other. */
function board(choices: readonly ServiceChoice[]): PartTypeDefinition {
  const made = parts.part("Decision board", { type: `${choices.length} answers`, category: "generic" });
  const top = 1550, pitch = 130;
  made.cylinder({ diameter: mm(260), height: mm(20) }, { id: "base", material: "#3b3f46" });
  made.box({ length: mm(50), width: mm(50), height: mm(top) }, { base: mm(20), y: mm(30), id: "post", material: "#3b3f46" });
  made.box({ length: mm(420), width: mm(20), height: mm(choices.length * pitch + 40) }, { base: mm(top - choices.length * pitch - 20), id: "plate", material: "#f2f2ee" });
  for (const [i, { says }] of choices.entries()) {
    const body = `answer_${i + 1}`, pressed = `pressed_${i + 1}`;
    made.instanceParam(pressed, { label: `${says} pressed`, kind: "length", min: 0, max: 12, default: 0 });
    // The board faces -y, which is a painting's "right": its "front" is +x.
    const face = made.material({ id: `says_${i + 1}`, name: `Answer ${i + 1}`, color: BUTTON.color, roughness: 0.5, paint: { color: buttonPaint(says) }, fit: "once", faces: ["right"] });
    made.box({ length: mm(BUTTON.wide), width: mm(24), height: mm(BUTTON.high) }, { y: mm(-22), base: mm(top - (i + 1) * pitch + 20), id: body, material: face });
    made.interaction({ id: body, name: says, trigger: "use", body, seconds: 0.2, states: [{ name: "Not chosen", action: "Take back", values: { [pressed]: 0 } }, { name: "Chosen", action: "Decide", values: { [pressed]: 12 } }] });
  }
  made.mechanism({
    bodies: choices.map(({ says }, i) => ({ id: `answer_${i + 1}`, name: says, features: [`answer_${i + 1}`] })),
    joints: choices.map((_, i) => ({ kind: "prismatic" as const, id: `slide_${i + 1}`, name: `Button ${i + 1}`, parent: "ground", child: `answer_${i + 1}`, axis: { at: { x: 0, y: 0, z: 0 }, along: "y" as const }, value: { formula: `pressed_${i + 1}` } })),
    closures: [],
  });
  return made.build();
}

/** A binding name this call gives a newly generated part. */
const madeName = (view: string, id: string): string | null => (id.startsWith(`${view}-`) ? `made-${id.slice(view.length + 1)}` : null);

/** Existing records a prior game claims as generated. This naming is a claim, not proof of ownership. */
function claimedGameParts(elements: ModelState["elements"], view: string): string[] {
  const saved = elements[view], named = saved?.kind === "view" ? saved.props?.walkGame?.bindings.parts ?? {} : {};
  return Object.entries(named).flatMap(([name, id]) => (id !== null && name === madeName(view, id) && Object.hasOwn(elements, id) ? [id] : []));
}

/** What a script asked for, with every name looked up and each step given an id. */
interface Step { readonly id: string; readonly after?: string; readonly spec: ServiceStep; readonly kind: StepKind }
interface Way { readonly id: string; readonly label: string; readonly needs?: readonly string[]; readonly steps: readonly Step[] }

function readWays(given: readonly ServiceWay[], things: ReadonlySet<string>, caller: string): Way[] {
  if (!Array.isArray(given) || given.length === 0) throw new ScriptRunError(`${caller} needs ways: [{ label, steps }], at least one.`);
  return given.map((way: ServiceWay, w) => {
    const what = `${caller} ways[${w}]`;
    assertKnownOptions(way, WAY_OPTIONS, what);
    if (!Array.isArray(way.steps) || way.steps.length === 0) throw new ScriptRunError(`${what} needs steps.`);
    const has = (name: string, where: string) => { if (!things.has(name)) throw new ScriptRunError(`${where}: there is no "${name}" among the things. They are: ${[...things].join(", ") || "none"}.`); };
    way.needs?.forEach((name: string) => has(name, `${what} needs`));
    return {
      id: `way-${w + 1}`, label: way.label, ...(way.needs ? { needs: way.needs } : {}),
      steps: way.steps.map((spec: ServiceStep, n: number): Step => {
        const at = `${what} steps[${n}]`, kind = spec && kindOf(spec);
        if (!kind) throw new ScriptRunError(`${at} must say one of ${Object.keys(STEP_OPTIONS).join(", ")}.`);
        assertKnownOptions(spec, STEP_OPTIONS[kind], at);
        if ("bring" in spec) has(spec.bring, at);
        if ("decide" in spec) {
          spec.decide.forEach((choice, i) => assertKnownOptions(choice, CHOICE_OPTIONS, `${at} decide[${i}]`));
          if (spec.decide.length < 2 || spec.decide.length > MAX_CHOICES || spec.decide.filter((c) => c.right).length !== 1) throw new ScriptRunError(`${at} decide needs 2 to ${MAX_CHOICES} answers, one of them right: true.`);
        }
        // Save exactly the target and state measured before the asynchronous use check.
        let checked = spec;
        if ("open" in spec) {
          const { label, open, use, state, stand } = spec;
          const part = typeof open === "string" ? open : open?.id;
          if (typeof part !== "string" || !part) throw new ScriptRunError(`${at} open needs a placed part or its id.`);
          checked = { label, open: part,
            ...(use === undefined ? {} : { use }), ...(state === undefined ? {} : { state }), ...(stand === undefined ? {} : { stand }) };
        }
        return { id: `way-${w + 1}-${n + 1}`, ...(n > 0 ? { after: `way-${w + 1}-${n}` } : {}), spec: checked, kind };
      }),
    };
  });
}

const stopOf = (says: string, part: string, steps: readonly string[], more: Partial<ServiceStop> = {}): ServiceStop => ({ says, part, elementIds: [], steps, ...more });

/** Save through the game reader using physical part ids throughout. */
export async function serviceCall(ctx: ScriptContext, spec: ServiceCallSpec, save: (ctx: ScriptContext, spec: GameSpec) => string): Promise<ServiceCall> {
  const caller = "games.serviceCall";
  assertKnownOptions(spec, CALL_OPTIONS, caller);
  if (typeof spec.name !== "string" || !spec.name.trim()) throw new ScriptRunError(`${caller} needs a name.`);
  assertKnownOptions(spec.from, FROM_OPTIONS, `${caller} from`);
  const view = spec.id?.trim() || `game-${spec.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "service-call"}`;
  const level = levelOf(ctx, spec.from.level, `${caller} from level`), from = pointMm(spec.from, `${caller} from`);
  const things = [...spec.things ?? []].map((thing, i) => {
    assertKnownOptions(thing, THING_OPTIONS, `${caller} things[${i}]`);
    return { thing, name: thing.name, part: thing.part };
  });
  const thingId = (i: number) => `${view}-thing-${i + 1}`;
  const boardId = (id: string) => `${view}-board-${id}`;
  const names = new Set(things.map(({ name }) => name));
  if (names.size !== things.length) throw new ScriptRunError(`${caller}: two of the things have the same name.`);
  const ways = readWays(spec.ways, names, caller);
  const steps = ways.flatMap((way) => way.steps);

  // Measure the actual complete model before this game's edits. A saved game's
  // binding is not independent evidence that a physical part is only scenery:
  // another view can bind an existing obstruction under a made-* name. Do not
  // remove any saved part from engineering geometry. Newly planned props do
  // not exist yet; if an explicit edit moves/removes a saved prop, save and check again.
  const asked = steps.flatMap(({ id, spec: step }) => ("open" in step ? [{ id, step }] : []));
  const answers = await uses(ctx, asked.map(({ step }): UseCheckSpec => ({
    part: step.open, ...(step.use === undefined ? {} : { use: step.use }), ...(step.state === undefined ? {} : { to: step.state }), ...(step.stand ? { person: { at: step.stand } } : {}),
  })));
  const opens = new Map(asked.map(({ id }, i) => [id, answers[i]] as const));

  const types = onCompleteWorking(ctx, caller, ({ elements }) => {
    // A saved game binding is not independent creation provenance for a
    // physical model record. Refuse before any edit rather than moving,
    // retyping or deleting a part that might be someone's authored design.
    const claimed = [...new Set(claimedGameParts(elements, view))].sort();
    if (claimed.length > 0) throw new ScriptRunError(
      `${caller}: saved game "${view}" claims existing model records whose ownership is not proven: ${claimed.slice(0, 12).join(", ")}${claimed.length > 12 ? ", and " + (claimed.length - 12) + " more" : ""}. Nothing changed. Choose another game id, or review and explicitly clean up previous game props before rerunning.`,
    );
    // Check every proposed id before creating even the first type or prop.
    // The script can catch a refusal and still preview the rest of its edits.
    const checkId = (id: string) => {
      if (Object.hasOwn(elements, id)) throw new ScriptRunError(`${caller}: "${id}" is already in the model. This game will not overwrite an existing record; choose another game id or explicitly reference the existing part.`);
    };
    things.forEach(({ part }, i) => { if (part === undefined) checkId(thingId(i)); });
    for (const step of steps) if (step.kind === "decide") checkId(boardId(step.id));
    return new Set<string>(elementsOfKind(elements, "part_type").map((t) => t.id));
  });
  const define = (typeId: string, make: () => PartTypeDefinition) => {
    if (!types.has(typeId)) ctx.edit({ type: "save_part_types", types: [{ typeId, definition: make() }] });
    types.add(typeId);
    return typeId;
  };
  const created = new Set<string>();
  const place = (id: string, at: PlanPoint & On, more: { readonly type: string; readonly mark: string; readonly rotationDeg?: number; readonly mount?: "on_side"; readonly height?: Measure }, what: string) => {
    assertKnownOptions(at, AT_OPTIONS, what);
    pointMm(at, what);
    equipment.place(ctx, { id, level: at.level === undefined ? level : levelOf(ctx, at.level, `${what} level`), at: { x: at.x, y: at.y }, ...more });
    created.add(id);
    return id;
  };

  const items = things.map(({ thing, name, part }, i): GameItemSpec & { readonly name: string } => {
    const what = `${caller} things[${i}]`;
    const { hands, kg } = thing;
    if ([thing.ladder, thing.type, part].filter((v) => v !== undefined).length > 1) throw new ScriptRunError(`${what}: say ladder, type or part, not two of them.`);
    const own = { name, ...(hands !== undefined ? { hands } : thing.ladder ? { hands: 2 } : {}), ...(kg !== undefined ? { kg } : {}) };
    if (part !== undefined) return { ...own, part, ...(thing.at ? { at: thing.at } : {}) };
    const at = thing.at ?? { x: mm(from.x), y: mm(from.y - ROW_MM * (i + 1)) }, id = thingId(i);
    if (!thing.ladder) return { ...own, part: place(id, at, { type: thing.type ?? define(BAG_TYPE, bag), mark: name }, `${what} at`) };
    const length = measureIn(thing.ladder, "mm"), spot = pointMm(at, `${what} at`);
    if (!(length >= 1500 && length <= 15_000)) throw new ScriptRunError(`${what} ladder must be from 5 ft to 49 ft long.`);
    // It lies on its edge, and is taken by the middle.
    place(id, { ...at, x: mm(spot.x + length / 2) }, { type: define(`games.ladder-${Math.round(length)}`, () => ladder(length)), mark: name, mount: "on_side", height: mm(LADDER_WIDE_MM / 2) }, `${what} at`);
    return { ...own, part: id, at: { ...at } };
  });
  const old = steps.flatMap(({ id, spec: step }) => ("take" in step ? [{ id, item: { part: step.take, ...(step.name ? { name: step.name } : {}), ...(step.hands !== undefined ? { hands: step.hands } : {}), ...(step.kg !== undefined ? { kg: step.kg } : {}) } satisfies GameItemSpec }] : []));

  // What was measured, and what couldn't be.
  const found: ServiceStop[] = [], notChecked: ServiceStop[] = [];
  const stops: GameStopSpec[] = [];
  const add = (stop: ServiceStop, objectives: readonly string[], checked = true) => {
    (checked ? found : notChecked).push(stop);
    stops.push({
      part: stop.part, ...(stop.use !== undefined ? { interaction: stop.use } : {}), say: stop.says, objectives, ...(checked ? {} : { checked: false }),
      ...(stop.elementIds.length > 0 ? { elementIds: stop.elementIds } : {}), ...(stop.needsMm !== undefined ? { needsMm: stop.needsMm } : {}), ...(stop.hasMm !== undefined ? { hasMm: stop.hasMm } : {}),
    });
  };
  const same = new Map<string, { readonly answer: UseMoveAnswer; readonly on: Step[] }>();
  for (const step of steps) {
    const answer = opens.get(step.id);
    if (!answer) continue;
    // The same cover on two ways is one thing in the way. Where they stand to open it can differ.
    const key = JSON.stringify([answer.partId, answer.use, answer.state, answer.says, answer.state === "clear" ? [...answer.person?.standsIn ?? []].sort() : []]), known = same.get(key);
    if (known) known.on.push(step); else same.set(key, { answer, on: [step] });
  }
  for (const { answer, on } of same.values()) {
    const { partId, use, state, says, inTheWay, needsMm, hasMm, person } = answer, labels = on.map(({ spec: s }) => s.label), ids = on.map(({ id }) => id);
    const measured = { use, elementIds: inTheWay.filter((o) => state !== "blocked" || o.sure).map((o) => o.obstacleId), ...(needsMm === null ? {} : { needsMm }), ...(hasMm === null ? {} : { hasMm }) };
    if (state !== "clear") add(stopOf(says, partId, labels, measured), ids, state === "blocked");
    else if (person && person.standsIn.length > 0) {
      const them = onCompleteWorking(ctx, caller, ({ elements }) => person.standsIn.slice(0, 3).map((id) => { const el = elements[id]; return el ? elementName(elements, el) : id; }).join(", "));
      add(stopOf(`There is no room to stand there and use it: ${them} ${person.standsIn.length === 1 ? "is" : "are"} in the way.`, partId, labels, { use, elementIds: person.standsIn }), ids);
    }
  }

  const read = onCompleteWorking(ctx, caller, (model) => {
    const { elements } = model, units = unitSystemOf(model);
    const typeOf = (part: Part) => { const el = elements[idOf(part)], type = el?.kind === "part" ? elements[el.typeId] : undefined; return type?.kind === "part_type" ? type.definition : undefined; };
    const elevation = (id: string | undefined) => { const el = elements[id ?? ""]; return el?.kind === "level" ? el.elevationMm : 0; };
    const levelsOf = (part: Part) => { const el = elements[idOf(part)]; return el && "levelId" in el && typeof el.levelId === "string" ? [el.levelId] : []; };
    // The highest floor anyone goes to work on.
    const highest = Math.max(...steps.flatMap(({ spec: step }) => ("open" in step ? levelsOf(step.open) : "take" in step ? levelsOf(step.take) : [])).map(elevation), elevation(level));
    const rise = highest - elevation(level);
    return {
      leans: items.flatMap((item) => {
        const type = typeOf(item.part), lean = type && leanOf(type);
        const short = lean && rise > 0 ? leanAgainst(lean, { riseMm: rise }).problems[0] : undefined;
        return short ? [{ item, says: `${leanProblemText(item.name, short, units)}.`, needsMm: short.needsMm, hasMm: short.hasMm }] : [];
      }),
      units,
    };
  });
  for (const { item, says, needsMm, hasMm } of read.leans) add(stopOf(says, idOf(item.part as Part), [], { needsMm, hasMm }), []);

  // One board for each question. The same question asked on two ways has the same type.
  const boards = new Map(steps.flatMap(({ id, spec: step }) => {
    if (!("decide" in step)) return [];
    const type = define(`games.answers-${sha256HexOf(JSON.stringify(step.decide.map((c) => c.says))).slice(0, 10)}`, () => board(step.decide));
    return [[id, place(boardId(id), step.at, { type, mark: "Decide", rotationDeg: step.turnDeg ?? 0 }, `${caller} ${step.label} at`)] as const];
  }));

  const vehicle = { x: spec.from.x, y: spec.from.y, level, radius: spec.from.radius ?? mm(FROM_RADIUS_MM) };
  const objective = ({ id, after, spec: step }: Step): GameObjectiveSpec => {
    const base = { id, label: step.label, role: ME, points: 10, ...(after ? { after: [after] } : {}) };
    if ("open" in step) {
      // What was measured is what they have to do. A dial has no state to name, so turning it counts.
      const answer = opens.get(id), state = step.state ?? (typeof answer?.to === "string" ? answer.to : undefined);
      return { ...base, kind: "use", part: step.open, interaction: answer?.use ?? step.use ?? "", ...(state === undefined ? {} : { state }) };
    }
    if ("bring" in step) return { ...base, kind: "bring", part: items.find(({ name }) => name === step.bring)?.part ?? "", at: { ...step.to, level: step.to.level ?? level, radius: mm(1200) }, ...(step.height ? { height: step.height } : {}) };
    if ("take" in step) return { ...base, kind: "bring", part: step.take, at: FROM };
    if ("go" in step) return { ...base, kind: "reach", at: { ...step.go, level: step.go.level ?? level, radius: step.radius ?? mm(1200) } };
    return { ...base, kind: "use", part: boards.get(id) ?? "", interaction: `answer_${step.decide.findIndex((c) => c.right) + 1}`, state: "Chosen" };
  };
  const decided = steps.flatMap(({ id, spec: step }) => ("decide" in step ? step.decide.map((choice, i) => ({ choice, chosen: { part: boards.get(id) ?? "", interaction: `answer_${i + 1}` } })) : []));
  const wrong = decided.filter(({ choice }) => !choice.right);
  const penalties: GamePenaltySpec[] = wrong.map(({ choice, chosen }, i) => ({ id: `wrong-${i + 1}`, label: choice.says, points: spec.wrongPoints ?? 5, when: { kind: "used", ...chosen, state: "Chosen" } }));
  const carried = [...items, ...old.map(({ item }) => item)];
  const rules: GameRuleSpec[] = [
    // A trip is leaving the vehicle with something taken there.
    ...(items.length > 0 ? [
      { id: "loaded", when: items.map(({ part }) => ({ kind: "pick" as const, part })), if: [{ kind: "inside" as const, place: FROM }], do: { kind: "count" as const, counter: "loaded", to: 1 } },
      { id: "trip", when: { kind: "leave" as const, place: FROM }, if: [{ kind: "counter" as const, counter: "loaded", atLeast: 1 }], do: [{ kind: "count" as const, counter: "trips", by: 1 }, { kind: "count" as const, counter: "loaded", to: 0 }] },
    ] : []),
    ...decided.map(({ choice, chosen }, i): GameRuleSpec => ({
      id: `decided-${i + 1}`, when: { kind: "used", ...chosen, state: "Chosen" },
      do: [{ kind: "sound", sound: choice.right ? "chime" : "buzzer" }, ...(choice.because ? [{ kind: "say" as const, text: choice.because, seconds: 8 }] : []), ...(choice.right ? [] : [{ kind: "set" as const, ...chosen, state: "Not chosen" }])],
    })),
  ];
  // Only records actually created by this call get generated binding names.
  const made = Object.fromEntries([...created].flatMap((id) => { const name = madeName(view, id); return name ? [[name, id]] : []; }));
  const game = (more: readonly GameStopSpec[]): GameSpec => ({
    id: view, name: spec.name, ...(spec.title ? { title: spec.title } : {}), ...(spec.intro ? { intro: spec.intro } : {}), level, parts: made, places: { [FROM]: vehicle },
    ...(spec.timeLimitSeconds !== undefined ? { timeLimitSeconds: spec.timeLimitSeconds } : {}),
    roles: [{ id: ME, name: "Mechanic", start: FROM }],
    counters: [{ id: "trips", label: "Trips" }, { id: "loaded" }],
    items: carried, carries: spec.carries ?? {},
    objectives: steps.map(objective),
    ways: ways.map(({ id, label, steps: own }): GameWaySpec => ({ id, label, objectives: own.map((s) => s.id) })),
    stops: more, penalties, rules,
  });
  save(ctx, game(stops));

  // What each weighs is the saved game's to say: it has read the types.
  const { heavy, trips } = onCompleteWorking(ctx, caller, (model) => {
    const el = model.elements[view], saved: WalkGame | undefined = el?.kind === "view" ? el.props?.walkGame : undefined;
    const bound = saved && bindWalkGame(saved, model.elements), limit = saved?.carries ?? {};
    const loads = (saved?.items ?? []).map((item) => ({ ...item, id: bound?.parts.get(item.part) ?? "" }));
    const brings = (way: Way) => way.needs ?? way.steps.flatMap(({ spec: step }) => ("bring" in step ? [step.bring] : []));
    return {
      heavy: loads.flatMap((load) => { const refusal = carryRefusal(limit, [], load); return refusal ? [{ id: load.id, says: `${carryRefusalText(load.name, refusal, read.units)}.` }] : []; }),
      trips: ways.map((way) => { const own = loads.filter(({ name }) => brings(way).includes(name)); return tripsFor(limit, own).trips.map((trip) => trip.map((n) => own[n]?.name ?? "")); }),
    };
  });
  for (const { id, says } of heavy) {
    const kept = steps.filter(({ spec: step }) => ("bring" in step && idOf(items.find(({ name }) => name === step.bring)?.part as Part) === id) || ("take" in step && idOf(step.take) === id));
    add(stopOf(says, id, kept.map(({ spec: s }) => s.label)), kept.map((s) => s.id));
  }
  if (heavy.length > 0) save(ctx, game(stops));

  const among = (own: readonly Step[], checked: boolean) => { const ids = new Set(stops.filter((s) => (s.checked !== false) === checked).flatMap((s) => s.objectives ?? [])); return own.some(({ id }) => ids.has(id)); };
  return { view, stops: found, notChecked, ways: ways.map(({ label, steps: own }, i) => ({ label, possible: among(own, true) ? false : among(own, false) ? null : true, trips: trips[i] ?? [] })) };
}
