import { canonicalJson, copyPlainData, isReadonlyArray, isSafetyZoneSubjectCategory, isSafetyZoneTrigger, sha384Digest, type SafetyZoneSubject, type SafetyZoneTrigger } from "@permitzip/bim-kernel";
import type { FlexPaveInput as NativeFlexPaveInput, FlexBox, FlexPaveCheck, ArticulatedYardInput, ArticulatedYardReceipt, HeldTrackInput, LoadHandoverInput, JointPathAnswer, JointPathMove, MoveAnswer, MoveSequence, MoveSequenceAnswer, MoveStep, SafetyZoneCheckAnswer, SafetyZoneCheckRequest, SafetyZoneMotion, SafetyZoneWhen, StraightMove, TierCheck, TierFixture, TimedVehicleDeclaration, TimedVehicleAnswer, TurnMove, TurnMoveAnswer, UseMove, UseMoveAnswer, VehicleMove, VehicleMoveAnswer, ScissorLiftInput, MomentBalanceInput, VehicleSteerInput as NativeSteering, VehicleSteerWitnessCheck } from "@permitzip/bim-moves";
import { measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { refuseExtraUnit } from "./length-option";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { replayField } from "./replay-field";
import { onCompleteWorking, onUneditedInput, ScriptBuildError } from "./working";

export type SlideCheckSpec = Omit<StraightMove, "fromMm" | "toMm"> & { from: Measure; to: Measure };
/** A hinged part: angles about an axis through a pivot, both in the part's own frame. Without a pivot it turns about its insertion point. */
export type TurnCheckSpec = Omit<TurnMove, "fromDeg" | "toDeg" | "localPivotMm"> & { from: Measure; to: Measure; localPivot?: readonly [Measure, Measure, Measure] };
type LengthSpan = readonly [from: Measure, to: Measure];
/** An upright box of the vehicle: x ahead (+) and y left (+) of the middle of the axle that doesn't steer, z above the floor. */
export interface VehiclePieceSpec { id: string; x: LengthSpan; y: LengthSpan; z: LengthSpan }
/** Negative lengths and angles reverse. `side` is where the centre of the turn lies, looking ahead (+x). */
export type DriveSegmentSpec = { kind: "straight"; length: Measure } | { kind: "arc"; radius: Measure; side: "left" | "right"; deg: number };
/** Something in the way that isn't modelled, in world x and y, with z above the level. */
export type ObstacleSpec = { id: string; z: LengthSpan } & (
  { kind: "box"; x: LengthSpan; y: LengthSpan; rotDeg?: number } | { kind: "post"; at: { x: Measure; y: Measure }; radius: Measure });
export interface VehicleCheckSpec {
  kind: "vehicle";
  vehicle: { wheelbase: Measure; maxSteerDeg: number; pieces: readonly VehiclePieceSpec[] };
  /** The level whose floor it drives on. */
  levelId: string;
  /** The placed part this vehicle stands for, so it isn't an obstacle to itself. It must stand where the drive starts. */
  partId?: string;
  start: { x: Measure; y: Measure; headingDeg: number };
  segments: readonly DriveSegmentSpec[];
  obstacles?: readonly ObstacleSpec[];
}
/** Each frame names every direct joint angle on the placed part. */
export type JointPathCheckSpec = Omit<JointPathMove, "frames"> & { frames: readonly Readonly<Record<string, Measure>>[] };
/** One move in a sequence, `by` a length or an angle from where the steps before it left the part. */
export type MoveStepSpec = (Omit<SlideCheckSpec, "kind" | "from" | "to"> & { kind: "slide"; by: Measure }) | (Omit<TurnCheckSpec, "from" | "to"> & { by: Measure });
/** Moves of any parts, one after another. */
export interface MoveSequenceSpec { kind: "sequence"; steps: readonly MoveStepSpec[] }
export type MoveCheckSpec = SlideCheckSpec | TurnCheckSpec | VehicleCheckSpec | JointPathCheckSpec | MoveSequenceSpec;

const PATH_OPTIONS = knownOptionKeys<JointPathCheckSpec>({ partId: true, kind: true, frames: true, maxPoses: true });
function jointPathMove(spec: JointPathCheckSpec): JointPathMove {
  assertKnownOptions(spec, PATH_OPTIONS, "checks.move joint-path");
  if (!Array.isArray(spec.frames) || spec.frames.length < 2 || spec.frames.length > 129)
    throw new ScriptBuildError("Give checks.move joint-path 2 to 129 frames of joint angles.");
  const frames = Array.from<JointPathCheckSpec["frames"][number]>(spec.frames).map(frame => {
    if (!frame || typeof frame !== "object" || Array.isArray(frame))
      throw new ScriptBuildError("Give each joint-path frame as a map from parameter names to angles.");
    return Object.fromEntries(Object.entries(frame).map(([name, value]) => {
      if (value?.kind !== "angle" || !Number.isFinite(value.value))
        throw new ScriptBuildError(`Give ${name} a finite angle such as units.of("angle", 90, "deg").`);
      return [name, measureIn(value, "deg")];
    }));
  });
  return { kind: "joint-path", partId: spec.partId, frames, maxPoses: spec.maxPoses };
}

// Check the SI value before conversion. Otherwise arithmetic can turn a missing length into a zero-length drive.
function mm(length: Measure): number {
  refuseExtraUnit(length, "checks.move length");
  const value = length?.value;
  const converted = Number.isFinite(value) ? measureIn({ kind: length.kind, value }, "mm") : NaN;
  if (!Number.isFinite(converted)) throw new ScriptBuildError("Give checks.move a finite length such as units.mm(100).");
  return converted;
}
const span = ([from, to]: LengthSpan) => [mm(from), mm(to)] as const;

type OfKind<T extends { kind: string }, K extends T["kind"]> = Extract<T, { kind: K }>;
const SPEC_OPTIONS = knownOptionKeys<VehicleCheckSpec>({ kind: true, vehicle: true, levelId: true, partId: true, start: true, segments: true, obstacles: true });
const VEHICLE_OPTIONS = knownOptionKeys<VehicleCheckSpec["vehicle"]>({ wheelbase: true, maxSteerDeg: true, pieces: true });
const PIECE_OPTIONS = knownOptionKeys<VehiclePieceSpec>({ id: true, x: true, y: true, z: true });
const START_OPTIONS = knownOptionKeys<VehicleCheckSpec["start"]>({ x: true, y: true, headingDeg: true });
const AT_OPTIONS = knownOptionKeys<OfKind<ObstacleSpec, "post">["at"]>({ x: true, y: true });
const SEGMENT_OPTIONS = new Map<string, ReadonlySet<string>>([
  ["straight", knownOptionKeys<OfKind<DriveSegmentSpec, "straight">>({ kind: true, length: true })],
  ["arc", knownOptionKeys<OfKind<DriveSegmentSpec, "arc">>({ kind: true, radius: true, side: true, deg: true })],
]);
const OBSTACLE_OPTIONS = new Map<string, ReadonlySet<string>>([
  ["box", knownOptionKeys<OfKind<ObstacleSpec, "box">>({ id: true, kind: true, x: true, y: true, z: true, rotDeg: true })],
  ["post", knownOptionKeys<OfKind<ObstacleSpec, "post">>({ id: true, kind: true, at: true, radius: true, z: true })],
]);

function assertKnownKind(item: { kind: string }, kinds: ReadonlyMap<string, ReadonlySet<string>>, label: string): void {
  const options = kinds.get(item.kind);
  if (!options) throw new ScriptBuildError(`Unknown ${label} kind ${JSON.stringify(item.kind)}. Use ${[...kinds.keys()].join(" or ")}.`);
  assertKnownOptions(item, options, `${label} ${item.kind}`);
}

/** Scripts run without a type check, so a misspelled option must stop the check: left out, it could read clear. */
function assertVehicleOptions(spec: VehicleCheckSpec): void {
  assertKnownOptions(spec, SPEC_OPTIONS, "checks.move");
  assertKnownOptions(spec.vehicle, VEHICLE_OPTIONS, "checks.move vehicle");
  for (const piece of spec.vehicle.pieces) assertKnownOptions(piece, PIECE_OPTIONS, "checks.move vehicle piece");
  assertKnownOptions(spec.start, START_OPTIONS, "checks.move vehicle start");
  for (const segment of spec.segments) assertKnownKind(segment, SEGMENT_OPTIONS, "checks.move segment");
  for (const obstacle of spec.obstacles ?? []) {
    assertKnownKind(obstacle, OBSTACLE_OPTIONS, "checks.move obstacle");
    if (obstacle.kind === "post") assertKnownOptions(obstacle.at, AT_OPTIONS, "checks.move obstacle post at");
  }
}

/** Keep a single vehicle request before validating or converting any of its arrays.
 * Preserve the existing explicit-undefined spelling of the three optional fields.
 * The shared descriptor copier rejects holes, accessors, extra array properties and
 * non-plain data, and never invokes a caller's iterator or map method. */
function singleVehicleRequest(request: VehicleCheckSpec): VehicleCheckSpec {
  const invalid = (): never => { throw new ScriptBuildError("Give checks.move a vehicle drive as plain data with finite lengths."); };
  return copyPlainData(request, invalid, undefined, {
    optional: ["partId", "obstacles"],
    fields: { obstacles: { items: { when: ["kind", "box"], optional: ["rotDeg"] } } },
  });
}

function vehicleMove(spec: VehicleCheckSpec): VehicleMove {
  assertVehicleOptions(spec);
  const { vehicle, levelId, partId, start, segments, obstacles = [] } = spec;
  return {
    kind: "vehicle", levelId, ...(partId === undefined ? {} : { partId }),
    vehicle: {
      wheelbaseMm: mm(vehicle.wheelbase), maxSteerDeg: vehicle.maxSteerDeg,
      pieces: Array.from(vehicle.pieces, ({ id, x, y, z }) => ({ id, x: span(x), y: span(y), z: span(z) })),
    },
    start: { x: mm(start.x), y: mm(start.y), headingDeg: start.headingDeg },
    segments: Array.from(segments, (s) => (s.kind === "straight" ? { kind: s.kind, lengthMm: mm(s.length) } : { kind: s.kind, radiusMm: mm(s.radius), side: s.side, deg: s.deg })),
    obstacles: Array.from(obstacles, (o) => (o.kind === "box"
      ? { id: o.id, kind: o.kind, x: span(o.x), y: span(o.y), z: span(o.z), rotDeg: o.rotDeg === undefined ? 0 : o.rotDeg }
      : { id: o.id, kind: o.kind, at: [mm(o.at.x), mm(o.at.y)], radiusMm: mm(o.radius), z: span(o.z) })),
  };
}

const TURN_OPTIONS = knownOptionKeys<TurnCheckSpec>({ partId: true, kind: true, localAxis: true, localPivot: true, from: true, to: true, restsOn: true });

/** Left out, the pivot is the insertion point. One given but unreadable, even undefined, must stop the check: the wrong pivot could read clear. */
function pivotMm(spec: Pick<TurnCheckSpec, "localPivot">): TurnMove["localPivotMm"] {
  if (!("localPivot" in spec)) return [0, 0, 0];
  const pivot = spec.localPivot;
  if (!Array.isArray(pivot) || pivot.length !== 3 || Array.from<Partial<Measure> | null | undefined>(pivot).some(v => v?.kind !== "length" || !Number.isFinite(v.value)))
    throw new ScriptBuildError("Give localPivot as three lengths in checks.move, such as [units.mm(-450), units.mm(0), units.mm(0)]. Leave it out to turn the part about its insertion point.");
  const [x, y, z] = pivot;
  return [mm(x), mm(y), mm(z)];
}

const SEQUENCE_OPTIONS = knownOptionKeys<MoveSequenceSpec>({ kind: true, steps: true });
const STEP_OPTIONS = new Map<string, ReadonlySet<string>>([
  ["slide", knownOptionKeys<OfKind<MoveStepSpec, "slide">>({ partId: true, kind: true, localAxis: true, by: true, restsOn: true })],
  ["turn", knownOptionKeys<OfKind<MoveStepSpec, "turn">>({ partId: true, kind: true, localAxis: true, localPivot: true, by: true, restsOn: true })],
]);

/** Copied before the first await, like a pair of drives. */
function moveSequence(request: MoveSequenceSpec): MoveSequence {
  const spec = copyPlainData(request, () => { throw new ScriptBuildError("Give checks.move a sequence as plain data with finite lengths and angles. Leave out restsOn or localPivot instead of passing undefined."); });
  assertKnownOptions(spec, SEQUENCE_OPTIONS, "checks.move sequence");
  if (!isReadonlyArray(spec.steps) || spec.steps.length < 1 || spec.steps.length > 32) throw new ScriptBuildError("Give checks.move a sequence of 1 to 32 steps.");
  const steps = spec.steps.map((step): MoveStep => {
    assertKnownKind(step, STEP_OPTIONS, "checks.move sequence step");
    const { partId, localAxis, restsOn } = step, unit = step.kind === "turn" ? "angle" : "length";
    if (step.by?.kind !== unit) throw new ScriptBuildError(`Give \`by\` as ${unit === "angle" ? "an angle" : "a length"} in a checks.move sequence ${step.kind}. It counts from where the steps before it left the part.`);
    const same = { partId, localAxis, ...(restsOn === undefined ? {} : { restsOn }) };
    return step.kind === "turn" ? { ...same, kind: "turn", localPivotMm: pivotMm(step), byDeg: measureIn(step.by, "deg") } : { ...same, kind: "slide", byMm: mm(step.by) };
  });
  return { kind: "sequence", steps };
}

/** What the engine is asked, copied once out of the script's own object. What isn't plain data becomes `refused`, a value the engine
 * turns down, so the script can't mend it while the engine loads. */
function kept<T>(value: T, refused: T): T {
  try { return copyPlainData(value, () => { throw new ScriptBuildError("Give checks.move plain data."); }); } catch { return refused; }
}

/** Read before the first await: the engine loads lazily, and a script may reuse one object for its next question meanwhile. */
function oneMove(spec: OfKind<MoveCheckSpec, SlideCheckSpec["kind"] | "turn" | "vehicle" | "joint-path">): StraightMove | TurnMove | VehicleMove | JointPathMove {
  if (spec.kind === "joint-path") return jointPathMove(spec);
  if (spec.kind === "vehicle") return vehicleMove(singleVehicleRequest(spec));
  const field = Object.getOwnPropertyDescriptor(spec, "restsOn");
  if ("restsOn" in spec && (!field?.enumerable || !Object.hasOwn(field, "value"))) {
    throw new ScriptBuildError("Give restsOn as a list of support ids on the move itself.");
  }
  const restsOn = field?.value as readonly string[] | undefined;
  const same = { partId: spec.partId, localAxis: kept(spec.localAxis, [NaN, NaN, NaN]), ...(restsOn !== undefined ? { restsOn: kept(restsOn, [""]) } : {}) };
  if (spec.kind !== "turn") return { ...same, kind: spec.kind, fromMm: mm(spec.from), toMm: mm(spec.to) };
  assertKnownOptions(spec, TURN_OPTIONS, "checks.move turn");
  if (![spec.from, spec.to].every(v => v?.kind === "angle" && Number.isFinite(v.value))) throw new ScriptBuildError("Give finite from and to angles in checks.move turn.");
  return { ...same, kind: "turn", localPivotMm: pivotMm(spec), fromDeg: measureIn(spec.from, "deg"), toDeg: measureIn(spec.to, "deg") };
}

type VehiclePair = readonly [VehicleCheckSpec, VehicleCheckSpec];
const pairRequest = (spec: MoveCheckSpec | VehiclePair): spec is VehiclePair => Array.isArray(spec);

/** Snapshot both declarations before the first await. No script data accessor,
 * iterator or serializer may run between the model read and either answer. */
function readDrivePair(spec: VehiclePair): [VehicleMove, VehicleMove] {
  const invalid = (): never => { throw new ScriptBuildError("Give checks.move two vehicle drives as plain data with finite lengths."); };
  const pair = copyPlainData(spec, invalid, { depth: 12, entries: 16384, characters: 65536 });
  if (pair.length !== 2 || pair.some(d => d?.kind !== "vehicle")) return invalid();
  return [vehicleMove(pair[0]), vehicleMove(pair[1])];
}

export async function move(ctx: ScriptContext, spec: VehiclePair): Promise<[VehicleMoveAnswer, VehicleMoveAnswer]>;
export async function move(ctx: ScriptContext, spec: SlideCheckSpec): Promise<MoveAnswer>;
export async function move(ctx: ScriptContext, spec: TurnCheckSpec): Promise<TurnMoveAnswer>;
export async function move(ctx: ScriptContext, spec: JointPathCheckSpec): Promise<JointPathAnswer>;
export async function move(ctx: ScriptContext, spec: VehicleCheckSpec): Promise<VehicleMoveAnswer>;
export async function move(ctx: ScriptContext, spec: MoveSequenceSpec): Promise<MoveSequenceAnswer>;
export async function move(ctx: ScriptContext, spec: MoveCheckSpec): Promise<MoveAnswer | TurnMoveAnswer | VehicleMoveAnswer | JointPathAnswer | MoveSequenceAnswer>;
export async function move(ctx: ScriptContext, request: MoveCheckSpec | VehiclePair): Promise<MoveAnswer | TurnMoveAnswer | VehicleMoveAnswer | JointPathAnswer | MoveSequenceAnswer | [VehicleMoveAnswer, VehicleMoveAnswer]> {
  const input = pairRequest(request) ? { drives: readDrivePair(request) } : request?.kind === "sequence" ? { sequence: moveSequence(request) } : { one: oneMove(request) };
  const { checkJointPathMove, checkMoveSequence, checkStraightMove, checkTurnMove, checkVehicleMove, checkVehiclePair, linkedMoveBounds } = await import("@permitzip/bim-moves");
  return onCompleteWorking(ctx, "checks.move", model => {
    const links = onUneditedInput(ctx, "checks.move", (_, slice) =>
      linkedMoveBounds(slice?.linkedSources ?? [], slice?.moveLinkInventoryComplete));
    if (input.drives) return checkVehiclePair(model, input.drives, links);
    if (input.sequence) return checkMoveSequence(model, input.sequence, links);
    const { one } = input;
    if (one.kind === "joint-path") return checkJointPathMove(model, one, links);
    if (one.kind === "vehicle") return checkVehicleMove(model, one, links);
    return one.kind === "turn" ? checkTurnMove(model, one, links) : checkStraightMove(model, one, links);
  });
}

/** One thing people can use on a placed part, or one of its clear spaces, to be tried where the part stands. */
export interface UseCheckSpec extends Pick<UseMove, "use" | "from" | "to" | "clearance"> {
  part: string | { readonly id: string };
  /** Someone standing there to work it. Without `z`, on what the part stands on. */
  person?: { at: { x: Measure; y: Measure; z?: Measure } };
}
const USE_OPTIONS = knownOptionKeys<UseCheckSpec>({ part: true, use: true, from: true, to: true, clearance: true, person: true });
const PERSON_OPTIONS = knownOptionKeys<NonNullable<UseCheckSpec["person"]>>({ at: true });
const FEET_OPTIONS = knownOptionKeys<NonNullable<UseCheckSpec["person"]>["at"]>({ x: true, y: true, z: true });

function useMove(spec: UseCheckSpec): Omit<UseMove, "kind"> {
  assertKnownOptions(spec, USE_OPTIONS, "checks.uses");
  const { part, use, from, to, clearance, person } = spec, partId = typeof part === "string" ? part : part?.id;
  if (typeof partId !== "string" || !partId) throw new ScriptBuildError("Give checks.uses a placed part, or its id, as part.");
  if (clearance !== undefined && (use !== undefined || from !== undefined || to !== undefined)) throw new ScriptBuildError("Ask checks.uses about a use or a clearance, not both at once.");
  if (person) { assertKnownOptions(person, PERSON_OPTIONS, "checks.uses person"); assertKnownOptions(person.at, FEET_OPTIONS, "checks.uses person at"); }
  return {
    partId, ...(use === undefined ? {} : { use }), ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }), ...(clearance === undefined ? {} : { clearance }),
    ...(person ? { person: { at: { x: mm(person.at.x), y: mm(person.at.y), ...(person.at.z === undefined ? {} : { z: mm(person.at.z) }) } } } : {}),
  };
}

/** Whether each of these can be opened all the way where it stands, and if not what is in the way and by how much. The model is read once for all of them. */
export async function uses(ctx: ScriptContext, asks: readonly UseCheckSpec[]): Promise<readonly UseMoveAnswer[]> {
  if (!Array.isArray(asks)) throw new ScriptBuildError('checks.uses takes a list, such as [{ part: "cabinet-1", use: "cover" }].');
  const moves = asks.map((ask: UseCheckSpec) => useMove(ask));
  const { linkedMoveBounds, openUses } = await import("@permitzip/bim-moves");
  return onCompleteWorking(ctx, "checks.uses", (model) => {
    const open = openUses(model, onUneditedInput(ctx, "checks.uses", (_, slice) => linkedMoveBounds(slice?.linkedSources ?? [], slice?.moveLinkInventoryComplete)));
    return moves.map((one) => open.check(one));
  });
}

/** Keep the declaration and receipt as handed over. Call this before the first await:
 * the engine loads lazily, and the caller can change either object while it does. */
function handedOver<T>(input: T, replay: unknown): { declaration: T; field: ReturnType<typeof replayField> } | null {
  const invalid = (): never => { throw new ScriptBuildError("Invalid declared check data."); };
  try {
    const field = replayField(replay, "witness");
    return {
      declaration: copyPlainData(input, invalid),
      field: field && { value: copyPlainData(field.value, invalid) },
    };
  } catch (e) {
    if (e instanceof ScriptBuildError) return null;
    throw e;
  }
}

/** A receipt checks only the declared moving frames, obstacles and limits.
 * Supplying an unreadable receipt must never trigger a fresh calculation. */
export async function drivenMotion(fixture: TierFixture, replay?: { witness: unknown }): Promise<{ witness: unknown; check: TierCheck }> {
  const taken = handedOver(fixture, replay);
  const { checkDeclaredTierWitness, paveTier, tierProblem } = await import("@permitzip/bim-moves");
  if (!taken) return { witness: null, check: { status: "rejected", reason: "shape" } };
  const { declaration, field } = taken;
  const problem = tierProblem(declaration);
  if (problem) throw new ScriptBuildError("Invalid driven motion declaration: " + problem);
  if (field === null) return { witness: null, check: { status: "rejected", reason: "shape" } };
  const witness = field ? field.value : paveTier(declaration).witness;
  const check = checkDeclaredTierWitness(witness, declaration);
  return { witness: check.status === "ok" ? witness : null, check };
}

export type ArticulatedYardCheck =
  | { readonly ok: true; readonly verdict: ArticulatedYardReceipt["obstacles"]["verdict"]; readonly clearMs: readonly number[] | null;
      readonly turning: ArticulatedYardReceipt["travel"]["turning"]["status"]; readonly minimumMm: readonly [number, number];
      readonly hit: ArticulatedYardReceipt["obstacles"]["hit"] }
  | { readonly ok: false; readonly reason: "shape" | "rejected" };

/** A bounded declared program, not a model-backed vehicle move. */
export async function articulatedYard(input: ArticulatedYardInput, replay?: { witness: unknown }): Promise<{ witness: unknown; check: ArticulatedYardCheck }> {
  const field = replayField(replay, "witness");
  if (field === null) return { witness: null, check: { ok: false, reason: "shape" } };
  const invalid = (): never => { throw new ScriptBuildError("Invalid articulated yard proof data."); };
  const limits = { depth: 16, entries: 4096, characters: 32768 };
  let declaration: ArticulatedYardInput, witness: unknown;
  let engine: typeof import("@permitzip/bim-moves");
  try {
    // Both copies come before the first await, so a later change to either object can't reach the answer.
    declaration = copyPlainData(input, invalid, limits);
    if (field) witness = copyPlainData(field.value, invalid, limits);
    engine = await import("@permitzip/bim-moves");
    if (!field) witness = copyPlainData(engine.proveArticulatedYard(declaration), invalid, limits);
  } catch (e) {
    if (e instanceof RangeError || e instanceof ScriptBuildError) return { witness: null, check: { ok: false, reason: "shape" } };
    throw e;
  }
  if (!engine.readArticulatedYardWitness(witness, declaration)) return { witness: null, check: { ok: false, reason: "rejected" } };
  // The independent replay has just validated every record and bound its exact input.
  const receipt = witness as ArticulatedYardReceipt;
  return { witness, check: { ok: true, verdict: receipt.obstacles.verdict, clearMs: receipt.obstacles.clearMs,
    turning: receipt.travel.turning.status, minimumMm: receipt.travel.turning.minimumMm, hit: receipt.obstacles.hit } };
}

/** Caller-declared steering; Measure lengths and velocities, radians and seconds. No model inventory. */
type VehicleSteerRect = readonly [xmin: Measure, xmax: Measure, ymin: Measure, ymax: Measure];
type VehicleSteerWheelRates = readonly [fl: number, fr: number, rl: number, rr: number];
interface VehicleSteerBase {
  readonly start: { readonly x: Measure; readonly y: Measure; readonly yaw: number };
  readonly obstacles: readonly { readonly id: string; readonly rect: VehicleSteerRect }[];
  readonly maxTurningDiameter: Measure;
}
export type VehicleSteerInput = VehicleSteerBase & (
  | { readonly kind: "all-wheel"; readonly body: VehicleSteerRect; readonly frontAxle: Measure; readonly rearAxle: Measure;
      readonly halfTrack: Measure; readonly steerLimit: number; readonly program: readonly { readonly duration: number; readonly mode: "crab" | "all-wheel"; readonly speed: Measure; readonly front: number; readonly rear: number }[] }
  | { readonly kind: "articulated"; readonly frontBody: VehicleSteerRect; readonly rearBody: VehicleSteerRect; readonly frontAxle: Measure; readonly rearAxle: Measure;
      readonly hingeLimit: number; readonly program: readonly { readonly duration: number; readonly speed: Measure; readonly hinge: number }[] }
  | { readonly kind: "differential"; readonly body: VehicleSteerRect; readonly wheelRadius: Measure; readonly track: Measure;
      readonly program: readonly { readonly duration: number; readonly left: number; readonly right: number }[] }
  | { readonly kind: "mecanum"; readonly body: VehicleSteerRect; readonly wheelRadius: Measure; readonly halfLength: Measure; readonly halfWidth: Measure;
      readonly wheelLimit: VehicleSteerWheelRates; readonly program: readonly ({ readonly duration: number } & ({ readonly wheels: VehicleSteerWheelRates } | { readonly command: { readonly vx: Measure; readonly vy: Measure; readonly w: number } }))[] }
);

/** Normalize the captured declaration once, before solving or replaying. Receipts stay in engine units. */
function steeringDeclaration(input: VehicleSteerInput): NativeSteering {
  const rect = (r: VehicleSteerRect) => {
    if (!Array.isArray(r) || r.length !== 4) throw new ScriptBuildError("Give four rectangle limits.");
    return [mm(r[0]), mm(r[1]), mm(r[2]), mm(r[3])] as const;
  };
  const speed = (v: Measure) => {
    if (!Number.isFinite(v?.value)) throw new ScriptBuildError("Give a finite vehicle speed.");
    return measureIn(v, "m/s") * 1000;
  };
  const common = {
    start: { ...input.start, x: mm(input.start.x), y: mm(input.start.y) },
    obstacles: input.obstacles.map(o => ({ ...o, rect: rect(o.rect) })),
    maxTurningDiameter: mm(input.maxTurningDiameter),
  };
  switch (input.kind) {
    case "all-wheel":
      return { ...input, ...common, body: rect(input.body), frontAxle: mm(input.frontAxle), rearAxle: mm(input.rearAxle),
        halfTrack: mm(input.halfTrack), program: input.program.map(p => ({ ...p, speed: speed(p.speed) })) };
    case "articulated":
      return { ...input, ...common, frontBody: rect(input.frontBody), rearBody: rect(input.rearBody),
        frontAxle: mm(input.frontAxle), rearAxle: mm(input.rearAxle), program: input.program.map(p => ({ ...p, speed: speed(p.speed) })) };
    case "differential":
      return { ...input, ...common, body: rect(input.body), wheelRadius: mm(input.wheelRadius), track: mm(input.track) };
    case "mecanum":
      return { ...input, ...common, body: rect(input.body), wheelRadius: mm(input.wheelRadius), halfLength: mm(input.halfLength),
        halfWidth: mm(input.halfWidth), program: input.program.map(p => "command" in p
          ? { ...p, command: { ...p.command, vx: speed(p.command.vx), vy: speed(p.command.vy) } } : p) };
    default:
      throw new ScriptBuildError("Unknown steering kind.");
  }
}

/** Snapshot strict JSON-like data without invoking accessors. A stored proof is
 * caller-controlled; it is not an opportunity to calculate a replacement. */
function steeringData<T>(value: T): T | null {
  try {
    return copyPlainData(value, () => { throw new ScriptBuildError("Invalid steering proof data."); },
      { depth: 16, entries: 100_000, characters: 4 * 1024 * 1024 });
  } catch { return null; }
}

export async function vehicleSteer(input: VehicleSteerInput, replay?: { witness: unknown }): Promise<{ witness: unknown; check: VehicleSteerWitnessCheck }> {
  const rejected = { witness: null, check: { ok: false, reason: "shape" } } as const;
  const field = replayField(replay, "witness");
  if (field === null) return rejected;
  const snapshot = steeringData(input);
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return rejected;
  let declaration: NativeSteering;
  try { declaration = steeringDeclaration(snapshot); } catch { return rejected; }
  // An own data field (even undefined) means replay, not a fresh solve. Copy
  // both paths so a returned receipt cannot mutate shared engine assumptions.
  const saved = field ? steeringData(field.value) : undefined;
  if (field && (saved === null || saved === undefined)) return rejected;
  const { solveVehicleSteer, checkVehicleSteerWitness } = await import("@permitzip/bim-moves");
  const witness = field ? saved : steeringData(solveVehicleSteer(declaration));
  if (witness === null) return rejected;
  const check = checkVehicleSteerWitness(witness, declaration);
  return { witness: check.ok ? witness : null, check };
}


export type HeldTrackCheck =
  | { readonly ok: true; readonly verdict: "met" | "short" | "not proven"; readonly checkedRange: readonly [number, number] | null }
  | { readonly ok: false; readonly reason: string };

export async function heldTrack(input: HeldTrackInput, replay?: { witness: unknown }): Promise<{ witness: unknown; check: HeldTrackCheck }> {
  const taken = handedOver(input, replay);
  if (!taken || taken.field === null) return { witness: null, check: { ok: false, reason: "shape" } };
  const { declaration, field } = taken;
  const { proveHeldTrack, checkDeclaredHeldTrackWitness } = await import("@permitzip/bim-moves");
  const witness = field ? field.value : proveHeldTrack(declaration);
  const check = checkDeclaredHeldTrackWitness(witness, declaration);
  return { witness: check.ok ? witness : null, check };
}

export type LoadedHandoverCheck =
  | { readonly accepted: true; readonly verdict: "met" | "short" | "not_proven"; readonly stop: string | null }
  | { readonly accepted: false; readonly reason: string | null };

export async function loadedHandover(input: LoadHandoverInput, replay?: { witness: unknown }): Promise<{ witness: unknown; check: LoadedHandoverCheck }> {
  const taken = handedOver(input, replay);
  if (!taken || taken.field === null) return { witness: null, check: { accepted: false, reason: "shape" } };
  const { declaration, field } = taken;
  const { proveLoadedHandover, checkLoadedHandoverForRequest } = await import("@permitzip/bim-moves");
  const current = proveLoadedHandover(declaration);
  const witness: unknown = field ? field.value : current;
  const checked = checkLoadedHandoverForRequest(witness, declaration);
  if (!checked.accepted) return { witness: null, check: { accepted: false, reason: checked.reason } };
  const { verdict, stop } = current.result;
  return { witness, check: { accepted: true, verdict, stop } };
}

export type DeclaredGraphCheck =
  | { readonly status: "ok"; readonly verdict: "clear" | "blocked" | "not_proven"; readonly stop: string | null; readonly failure: string | null }
  | { readonly status: "rejected"; readonly reason: string };

type GraphResult = { witness: unknown; check: DeclaredGraphCheck };
type Summary = Omit<Extract<DeclaredGraphCheck, { status: "ok" }>, "status">;
type GraphAdapter<T> = {
  prove(input: T): { status: "checked"; witness: unknown; summary: Summary } | { status: "not_proven"; reason: string };
  read(witness: unknown, input: T): { status: "ok"; summary: Summary } | { status: "rejected"; reason: string };
};

/** Snapshot both arguments before the lazy import. Never solve in place of a rejected replay. */
async function checkGraph<T>(input: T, replay: { witness: unknown } | undefined,
  adapter: (moves: typeof import("@permitzip/bim-moves")) => GraphAdapter<T>): Promise<GraphResult> {
  const reject = (reason: string): GraphResult => ({ witness: null, check: { status: "rejected", reason } });
  const invalid = (): never => { throw new Error("invalid graph data"); };
  let declaration: T, field: ReturnType<typeof replayField>;
  try {
    declaration = copyPlainData(input, invalid, { depth: 12, entries: 4096, characters: 65536 });
    field = replayField(replay === undefined ? undefined : copyPlainData(replay, invalid), "witness");
  } catch { return reject("shape"); }
  if (field === null) return reject("shape");
  const graph = adapter(await import("@permitzip/bim-moves"));
  const answer = field ? graph.read(field.value, declaration) : graph.prove(declaration);
  if (answer.status === "rejected" || answer.status === "not_proven") return reject(answer.reason);
  const { verdict, stop, failure } = answer.summary;
  return { witness: answer.status === "checked" ? answer.witness : field?.value, check: { status: "ok", verdict, stop, failure } };
}

export function scissorLift(input: ScissorLiftInput, replay?: { witness: unknown }): Promise<GraphResult> {
  return checkGraph(input, replay, moves => ({ prove: moves.proveScissorLift, read: moves.readScissorLiftWitness }));
}

export function momentBalance(input: MomentBalanceInput, replay?: { witness: unknown }): Promise<GraphResult> {
  return checkGraph(input, replay, moves => ({ prove: moves.proveMomentBalance, read: moves.readMomentBalanceWitness }));
}

/** Upright boxes in the axle frame. Give lengths and speeds as measures,
 * headings in degrees and the shared clock in seconds. */
export interface TimedVehicleSpec {
  readonly id: string;
  readonly pieces: readonly VehiclePieceSpec[];
  readonly start: { readonly x: Measure; readonly y: Measure; readonly headingDeg: number };
  readonly startS?: number | readonly [number, number];
  readonly legs: readonly (
    | { readonly kind: "straight"; readonly length: Measure; readonly speed: Measure }
    | { readonly kind: "wait"; readonly durationS: number }
    | { readonly kind: "arc"; readonly side: "left" | "right"; readonly radius: Measure; readonly deg: number; readonly speed: Measure }
  )[];
}
export type TimedVehiclePairSpec = readonly [TimedVehicleSpec, TimedVehicleSpec];
export type TimedVehiclePairCheck =
  | { readonly ok: true; readonly answer: TimedVehicleAnswer }
  | { readonly ok: false; readonly reason: string };

const TIMED_OPTIONS = knownOptionKeys<TimedVehicleSpec>({ id: true, pieces: true, start: true, startS: true, legs: true });
type TimedLeg = TimedVehicleSpec["legs"][number];
const TIMED_LEG_OPTIONS = new Map<string, ReadonlySet<string>>([
  ["straight", knownOptionKeys<OfKind<TimedLeg, "straight">>({ kind: true, length: true, speed: true })],
  ["wait", knownOptionKeys<OfKind<TimedLeg, "wait">>({ kind: true, durationS: true })],
  ["arc", knownOptionKeys<OfKind<TimedLeg, "arc">>({ kind: true, radius: true, side: true, deg: true, speed: true })],
]);

/** Normalize the captured input once. Replay compares and solves in the engine's units. */
function timedDeclaration(spec: TimedVehicleSpec): TimedVehicleDeclaration {
  assertKnownOptions(spec, TIMED_OPTIONS, "checks.timedVehiclePair");
  assertKnownOptions(spec.start, START_OPTIONS, "checks.timedVehiclePair start");
  const pieces = spec.pieces.map(piece => {
    assertKnownOptions(piece, PIECE_OPTIONS, "checks.timedVehiclePair piece");
    const { id, x, y, z } = piece;
    if (![x, y, z].every(s => isReadonlyArray(s) && s.length === 2)) throw new ScriptBuildError("Give two lengths per span.");
    return { id, x: span(x), y: span(y), z: span(z) };
  });
  const legs = spec.legs.map((leg): TimedVehicleDeclaration["legs"][number] => {
    assertKnownKind(leg, TIMED_LEG_OPTIONS, "checks.timedVehiclePair leg");
    if (leg.kind === "wait") return leg;
    if (leg.speed?.kind !== "velocity" || !Number.isFinite(leg.speed.value)) throw new ScriptBuildError("Give a finite velocity.");
    const speed = measureIn(leg.speed, "m/s");
    return leg.kind === "straight"
      ? { kind: leg.kind, lengthMm: mm(leg.length), speed }
      : { kind: leg.kind, radiusMm: mm(leg.radius), side: leg.side, deg: leg.deg, speed };
  });
  return { ...spec, pieces, start: { ...spec.start, x: mm(spec.start.x), y: mm(spec.start.y) }, legs };
}

const timedPairSchema = "mutiny.timed-vehicle-pair/1";
function timedPairDigest(value: unknown): string { return sha384Digest(new TextEncoder().encode(canonicalJson(value))); }
function timedPairRecord(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}
function timedPairFields(input: unknown, fields: readonly string[]): input is Record<string, unknown> {
  return timedPairRecord(input) && Object.keys(input).length === fields.length && fields.every(key => Object.hasOwn(input, key));
}
function timedAnswerShape(input: unknown): boolean {
  const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
  if (!timedPairRecord(input)) return false;
  if (input.state === "not-proven") return timedPairFields(input, ["state", "reason"]) && typeof input.reason === "string" && !!input.reason;
  if (input.state === "clear") return timedPairFields(input, ["state", "a", "b", "gapMm", "whenS"]) &&
    typeof input.a === "string" && typeof input.b === "string" && finite(input.gapMm) && input.gapMm > 0 && finite(input.whenS);
  if (input.state !== "blocked" || !timedPairFields(input, ["state", "a", "b", "gapMm", "bracketS"]) ||
      typeof input.a !== "string" || typeof input.b !== "string" || input.gapMm !== 0) return false;
  const span: unknown = input.bracketS;
  return Array.isArray(span) && span.length === 2 && finite(span[0]) && finite(span[1]) && span[0] <= span[1] && span[1] - span[0] <= 0.001;
}

/** Explicit simultaneous clock, not checks.move's unclocked pair. The
 * deterministic analytic query is rerun only for a shape-valid, matching,
 * sealed receipt; neither stale nor malformed replay can trigger a solve. */
export async function timedVehiclePair(input: TimedVehiclePairSpec, replay?: { witness: unknown }): Promise<{ witness: unknown; check: TimedVehiclePairCheck }> {
  const reject = (reason: string) => ({ witness: null, check: { ok: false as const, reason } });
  const invalid = (): never => { throw Error("timed vehicle pair needs plain data"); };
  let request: readonly [TimedVehicleDeclaration, TimedVehicleDeclaration];
  let saved: Record<string, unknown> | undefined;
  try {
    const field = replayField(replay, "witness");
    if (field === null) return reject("shape");
    const captured = copyPlainData(input, invalid, { depth: 12, entries: 16384, characters: 65536 });
    if (!isReadonlyArray(captured) || captured.length !== 2) return reject("shape");
    request = [timedDeclaration(captured[0]), timedDeclaration(captured[1])];
    if (field) {
      const envelope = copyPlainData(replay, invalid, { depth: 16, entries: 32768, characters: 131072 });
      if (!timedPairFields(envelope, ["witness"])) return reject("shape");
      const w = envelope.witness;
      if (!timedPairFields(w, ["schema", "request", "answer", "digest"]) || w.schema !== timedPairSchema ||
          !Array.isArray(w.request) || w.request.length !== 2 || !timedAnswerShape(w.answer) || typeof w.digest !== "string") return reject("shape");
      if (canonicalJson(request) !== canonicalJson(w.request)) return reject("stale");
      if (w.digest !== timedPairDigest({ schema: w.schema, request: w.request, answer: w.answer })) return reject("seal");
      saved = w;
    }
  } catch { return reject("shape"); }
  const { checkTimedVehiclePair } = await import("@permitzip/bim-moves");
  const [a, b] = request;
  const answer = checkTimedVehiclePair(a, b);
  if (!timedAnswerShape(answer)) return reject("answer");
  if (saved) {
    if (canonicalJson(saved.answer) !== canonicalJson(answer)) return reject("answer");
    return { witness: saved, check: { ok: true, answer } };
  }
  const body = { schema: timedPairSchema, request, answer };
  return { witness: { ...body, digest: timedPairDigest(body) }, check: { ok: true, answer } };
}

/** Caller-declared flex section. Blind drivers are dimensionless; shade
 * drivers and all physical lengths are typed measures. No model read. */
type FlexMeasureSpan = readonly [Measure, Measure];
type FlexMeasureBox = readonly [FlexMeasureSpan, FlexMeasureSpan];
type FlexPaveBase = {
  readonly obstacles: readonly FlexMeasureBox[];
  readonly folds: number;
  readonly layer: Measure;
  readonly foldReach: Measure;
  readonly deployed: Measure;
  readonly halfDepth: Measure;
  readonly allowance: Measure;
  readonly heightLimit: Measure;
  readonly maxDepth: number;
};
export type FlexPaveInput = FlexPaveBase & (
  | { readonly kind: "blind"; readonly driver: FlexBox }
  | { readonly kind: "shade"; readonly driver: FlexMeasureBox }
);
const invalidFlex = (): never => { throw new ScriptBuildError("Give checks.blindShade plain records with typed length measures."); };
function flexFields(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).length !== keys.length || !keys.every(key => Object.hasOwn(input, key))) return invalidFlex();
  return input as Record<string, unknown>;
}
function flexLength(input: unknown): number {
  const q = flexFields(input, ["kind", "value"]);
  if (q.kind !== "length" || typeof q.value !== "number" || !Number.isFinite(q.value)) return invalidFlex();
  return mm({ kind: "length", value: q.value });
}
function flexNumber(input: unknown): number {
  return typeof input === "number" && Number.isFinite(input) ? input : invalidFlex();
}
function flexBox(input: unknown, convert: (value: unknown) => number): FlexBox {
  if (!Array.isArray(input) || input.length !== 2) return invalidFlex();
  const range = (v: unknown): readonly [number, number] => {
    if (!Array.isArray(v) || v.length !== 2) return invalidFlex();
    return [convert(v[0]), convert(v[1])];
  };
  return [range(input[0]), range(input[1])];
}
/** Normalize to the unchanged engine declaration on a synchronous plain copy,
 * before the import, replay binding or solve. */
function flexDeclaration(input: unknown): NativeFlexPaveInput {
  const d = flexFields(input, ["kind", "driver", "obstacles", "folds", "layer", "foldReach", "deployed", "halfDepth", "allowance", "heightLimit", "maxDepth"]);
  if ((d.kind !== "blind" && d.kind !== "shade") || !Array.isArray(d.obstacles)) return invalidFlex();
  return {
    kind: d.kind, driver: flexBox(d.driver, d.kind === "blind" ? flexNumber : flexLength),
    obstacles: d.obstacles.map(v => flexBox(v, flexLength)), folds: flexNumber(d.folds),
    layer: flexLength(d.layer), foldReach: flexLength(d.foldReach), deployed: flexLength(d.deployed),
    halfDepth: flexLength(d.halfDepth), allowance: flexLength(d.allowance),
    heightLimit: flexLength(d.heightLimit), maxDepth: flexNumber(d.maxDepth),
  };
}

/** An independent replay of the current declaration, never recomputed. */
export async function blindShade(input: FlexPaveInput, replay?: { witness: unknown }): Promise<{ witness: unknown; check: FlexPaveCheck }> {
  const reject = { witness: null, check: { ok: false, reason: "shape" } } as const;
  const limits = { depth: 64, entries: 50_000, characters: 2_000_000 };
  let declaration: NativeFlexPaveInput, saved: unknown;
  try {
    declaration = flexDeclaration(copyPlainData(input, invalidFlex, limits));
    const envelope = replay === undefined ? undefined : copyPlainData(replay, invalidFlex, limits);
    const field = replayField(envelope, "witness");
    if (field === null) return reject;
    if (field) {
      flexFields(envelope, ["witness"]);
      saved = field.value;
    }
  } catch { return reject; }
  const { proveFlexPave, checkDeclaredFlexPaveWitness } = await import("@permitzip/bim-moves");
  try {
    const witness = replay === undefined ? proveFlexPave(declaration) : saved;
    const check = checkDeclaredFlexPaveWitness(witness, declaration);
    return { witness: check.ok ? witness : null, check };
  } catch { return reject; }
}

/** Standing or stationary presence at a plan point on a level (e.g. a worker or parked machine). */
export interface StandingMotionSpec {
  readonly kind: "standing";
  readonly level: string;
  readonly at: { readonly x: Measure; readonly y: Measure; readonly z?: Measure };
  readonly radius?: Measure;
  readonly height?: Measure;
}

/** Polyline path on a level (e.g. a worker walking or a plant travel line). */
export interface PathMotionSpec {
  readonly kind: "path";
  readonly level: string;
  readonly points: readonly { readonly x: Measure; readonly y: Measure }[];
  readonly radius?: Measure;
  readonly bottom?: Measure;
  readonly height?: Measure;
  readonly reversing?: boolean;
}

export type SafetyZoneMotionSpec = StandingMotionSpec | PathMotionSpec | VehicleCheckSpec | SlideCheckSpec | TurnCheckSpec;

/** Time window or instant for checking live safety zones (`at`, `from`/`to`, or 4D `stage`). */
export type SafetyZoneWhenSpec =
  | { readonly at: string }
  | { readonly from?: string; readonly to?: string }
  | { readonly stage: string };

/** Request to check a move or standing position against live operational site-safety zones. */
export interface SafetyZoneCheckSpec {
  readonly subject: SafetyZoneSubject;
  readonly motion: SafetyZoneMotionSpec;
  readonly when?: SafetyZoneWhenSpec;
  readonly activeTriggers?: readonly SafetyZoneTrigger[];
}

const SAFETY_ZONE_CHECK_OPTIONS = knownOptionKeys<SafetyZoneCheckSpec>({ subject: true, motion: true, when: true, activeTriggers: true });
const SUBJECT_OPTIONS = knownOptionKeys<SafetyZoneSubject>({ category: true, role: true });
const STANDING_OPTIONS = knownOptionKeys<StandingMotionSpec>({ kind: true, level: true, at: true, radius: true, height: true });
const STANDING_AT_OPTIONS = knownOptionKeys<StandingMotionSpec["at"]>({ x: true, y: true, z: true });
const PATH_MOTION_OPTIONS = knownOptionKeys<PathMotionSpec>({ kind: true, level: true, points: true, radius: true, bottom: true, height: true, reversing: true });
const PATH_POINT_OPTIONS = knownOptionKeys<{ readonly x: Measure; readonly y: Measure }>({ x: true, y: true });
const SLIDE_OPTIONS = knownOptionKeys<SlideCheckSpec>({ partId: true, kind: true, localAxis: true, from: true, to: true, restsOn: true });
const WHEN_AT_OPTIONS = knownOptionKeys<{ readonly at: string }>({ at: true });
const WHEN_STAGE_OPTIONS = knownOptionKeys<{ readonly stage: string }>({ stage: true });
const WHEN_RANGE_OPTIONS = knownOptionKeys<{ readonly from?: string; readonly to?: string }>({ from: true, to: true });

function nativeWhen(when: SafetyZoneWhenSpec | undefined): SafetyZoneWhen | undefined {
  if (when === undefined) return undefined;
  if (!when || typeof when !== "object") throw new ScriptBuildError("checks.safetyZones when must be { at }, { from?, to? }, or { stage }.");
  if ("at" in when) {
    assertKnownOptions(when, WHEN_AT_OPTIONS, "checks.safetyZones when");
    if (typeof when.at !== "string" || !when.at.trim()) throw new ScriptBuildError("checks.safetyZones when.at must be an ISO 8601 date or date-time.");
    return { at: when.at };
  }
  if ("stage" in when) {
    assertKnownOptions(when, WHEN_STAGE_OPTIONS, "checks.safetyZones when");
    if (typeof when.stage !== "string" || !when.stage.trim()) throw new ScriptBuildError("checks.safetyZones when.stage must be a construction stage id.");
    return { stageId: when.stage };
  }
  assertKnownOptions(when, WHEN_RANGE_OPTIONS, "checks.safetyZones when");
  return { ...(when.from !== undefined ? { from: when.from } : {}), ...(when.to !== undefined ? { to: when.to } : {}) };
}

/**
 * Check a move (straight slide, turn/slew, steered vehicle, polyline path) or
 * standing position against live operational site-safety zones in the model.
 * Reports breaches (`exclude`) and warnings (`warn`) citing each zone as the
 * witness, while respecting explicit `permit` rules (such as a signaller) and
 * inactive time windows or triggers.
 */
export async function safetyZonesCheck(ctx: ScriptContext, spec: SafetyZoneCheckSpec): Promise<SafetyZoneCheckAnswer> {
  if (!spec || typeof spec !== "object") throw new ScriptBuildError("checks.safetyZones takes { subject, motion, when?, activeTriggers? }.");
  assertKnownOptions(spec, SAFETY_ZONE_CHECK_OPTIONS, "checks.safetyZones");
  if (!spec.subject || typeof spec.subject !== "object") throw new ScriptBuildError('checks.safetyZones subject must be { category: "machines" | "people", role? }.');
  assertKnownOptions(spec.subject, SUBJECT_OPTIONS, "checks.safetyZones subject");
  if (!isSafetyZoneSubjectCategory(spec.subject.category)) {
    throw new ScriptBuildError('checks.safetyZones subject.category must be "machines" or "people".');
  }
  if (spec.subject.role !== undefined && (typeof spec.subject.role !== "string" || !spec.subject.role.trim())) {
    throw new ScriptBuildError("checks.safetyZones subject.role must be a non-empty string when given.");
  }
  if (spec.activeTriggers !== undefined) {
    if (!isReadonlyArray(spec.activeTriggers) || spec.activeTriggers.some((t) => !isSafetyZoneTrigger(t))) {
      throw new ScriptBuildError('checks.safetyZones activeTriggers must be a list of "always", "moving", "slewing", or "reversing".');
    }
  }
  if (!spec.motion || typeof spec.motion !== "object") throw new ScriptBuildError("checks.safetyZones needs motion.");
  const when = nativeWhen(spec.when);

  let nativeMotion: SafetyZoneMotion;
  const m = spec.motion;
  if (m.kind === "standing") {
    assertKnownOptions(m, STANDING_OPTIONS, "checks.safetyZones motion");
    if (!m.at || typeof m.at !== "object") throw new ScriptBuildError("checks.safetyZones standing motion needs at: { x, y, z? }.");
    assertKnownOptions(m.at, STANDING_AT_OPTIONS, "checks.safetyZones motion.at");
    nativeMotion = {
      kind: "standing",
      levelId: levelOf(ctx, m.level),
      at: { x: mm(m.at.x), y: mm(m.at.y), ...(m.at.z !== undefined ? { zMm: mm(m.at.z) } : {}) },
      ...(m.radius !== undefined ? { radiusMm: mm(m.radius) } : {}),
      ...(m.height !== undefined ? { heightMm: mm(m.height) } : {}),
    };
  } else if (m.kind === "path") {
    assertKnownOptions(m, PATH_MOTION_OPTIONS, "checks.safetyZones motion");
    if (!isReadonlyArray(m.points) || m.points.length < 2) throw new ScriptBuildError("checks.safetyZones path motion needs at least 2 points.");
    const points = m.points.map((p, i) => {
      if (!p || typeof p !== "object") throw new ScriptBuildError(`checks.safetyZones motion.points[${i}] must be { x, y }.`);
      assertKnownOptions(p, PATH_POINT_OPTIONS, `checks.safetyZones motion.points[${i}]`);
      return { x: mm(p.x), y: mm(p.y) };
    });
    nativeMotion = {
      kind: "path",
      levelId: levelOf(ctx, m.level),
      points,
      ...(m.radius !== undefined ? { radiusMm: mm(m.radius) } : {}),
      ...(m.bottom !== undefined ? { bottomMm: mm(m.bottom) } : {}),
      ...(m.height !== undefined ? { heightMm: mm(m.height) } : {}),
      ...(m.reversing !== undefined ? { reversing: m.reversing } : {}),
    };
  } else if (m.kind === "vehicle") {
    const drive = singleVehicleRequest(m);
    assertVehicleOptions(drive);
    const resolvedLevelId = levelOf(ctx, drive.levelId);
    nativeMotion = vehicleMove({ ...drive, levelId: resolvedLevelId });
  } else if (m.kind === "slide") {
    assertKnownOptions(m, SLIDE_OPTIONS, "checks.safetyZones motion");
    nativeMotion = {
      partId: m.partId,
      kind: "slide",
      localAxis: m.localAxis,
      fromMm: mm(m.from),
      toMm: mm(m.to),
      ...(m.restsOn !== undefined ? { restsOn: m.restsOn } : {}),
    };
  } else if (m.kind === "turn") {
    assertKnownOptions(m, TURN_OPTIONS, "checks.safetyZones motion");
    if (![m.from, m.to].every((v) => v?.kind === "angle" && Number.isFinite(v.value))) {
      throw new ScriptBuildError("Give finite from and to angles in checks.safetyZones turn motion.");
    }
    nativeMotion = {
      partId: m.partId,
      kind: "turn",
      localAxis: m.localAxis,
      localPivotMm: pivotMm(m),
      fromDeg: measureIn(m.from, "deg"),
      toDeg: measureIn(m.to, "deg"),
      ...(m.restsOn !== undefined ? { restsOn: m.restsOn } : {}),
    };
  } else {
    throw new ScriptBuildError('checks.safetyZones motion.kind must be "standing", "path", "vehicle", "slide", or "turn".');
  }

  const req: SafetyZoneCheckRequest = {
    subject: { category: spec.subject.category, ...(spec.subject.role !== undefined ? { role: spec.subject.role } : {}) },
    motion: nativeMotion,
    ...(when !== undefined ? { when } : {}),
    ...(spec.activeTriggers !== undefined ? { activeTriggers: spec.activeTriggers } : {}),
  };

  const { checkSafetyZoneMove } = await import("@permitzip/bim-moves");
  return onCompleteWorking(ctx, "checks.safetyZones", (model) => checkSafetyZoneMove(model, req));
}
