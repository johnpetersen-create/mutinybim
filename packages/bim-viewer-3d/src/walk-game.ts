import * as THREE from "three";
import {
  bindWalkGame,
  releaseFor,
  type WalkThrow,
  type Release,
  carryRefusalText,
  leanProblemText,
  DEFAULT_WALKER_BODY,
  DEFAULT_WALK_RADIUS_MM,
  DRIVE_USE_ID,
  GAME_SOUND_RANGE,
  heardFrom,
  hearingAt,
  hearingRange,
  WALK_LOCKED,
  walkIsFor,
  WalkGamePlay,
  walkRoleOf,
  WalkRound,
  type BimElement,
  type BoundWalkGame,
  type Heard,
  type ReachedItem,
  type RunPoint,
  type UnitSystem,
  type UseEvent,
  type ViewAtmosphere,
  type WalkFoot,
  type WalkGame,
  type WalkGameEffect,
  type WalkGameStatus,
  type WalkHearing,
} from "@permitzip/bim-kernel";
import { kernelToScene, MM, sceneToKernel, sceneToPoint } from "./coords";
import type { Wardrobe } from "./walk-avatars";
import { WalkBeacon } from "./walk-beacon";
import { CarriedPart } from "./walk-carried";
import type { ClimbedPart } from "./walk-climb";
import type { Held, HandHold } from "./walk-grip";
import { findLean, type LeanSpot } from "./walk-lean";
import { type WalkPartUse, type WalkPlay, type WalkPlayHost, type WalkPrompt } from "./walk-play";
import { WalkSign } from "./walk-sign";
import { WalkSounds } from "./walk-sounds";
import { avatar, listenerOf, type OtherWalker, type WalkPose } from "./walk-together";

type Place = { readonly x: number; readonly y: number; readonly z: number };

/** Looking up at least this much, someone with a long thing means to stand it up. */
const LOOKING_UP_RAD = 0.2;
/** What it could stand against, and where its foot could go. */
const LEAN_NEAR_M = 7;
/** How far off what a walker looks at a thing may be, metres. */
const AIM_M = 0.4;
/** Looking down at least this far sets down what a walker carries. */
const LOOKING_DOWN_RAD = -0.45;
/** Where an NPC holds a thing. */
const NPC_HOLDS_AT_M = 1.05;
const NPC_EYE_M = DEFAULT_WALKER_BODY.eyeHeightMm * MM;
/** Words at a place are over its floor, and an NPC's over their name. */
const SIGN_AT_M = 1.7;
const SPEECH_AT_M = 2.45;
/** Words said this near are also written on the screen. */
const HEARD_M = 12;
/** What is on the screen at once. The oldest goes first. */
const MAX_SAID = 4;
const MAX_SIGNS = 16;

/** Someone who gets a seat this soon after a round began starts where their role does. */
const BEGINNING_SECONDS = 1.5;

/** What a host shows about a play. Every word in it came from a saved game: draw it as text. */
export interface WalkGameView {
  readonly status: WalkGameStatus;
  /** The role this person plays; null while they only watch. */
  readonly role: string | null;
  /** Who they are in the play, to find what is theirs in `status`: the role, or one of several playing it. */
  readonly seat: string | null;
  /** The last thing that cost points, for a moment on the screen. */
  readonly lastPenalty: { readonly label: string; readonly points: number } | null;
  /** How many others in the walk play or watch the same round. */
  readonly others: number;
  /** They want to play and every seat is taken: they get the first that comes free. */
  readonly waits: boolean;
  /** What the walker can hear said now, oldest first. `from` is the NPC who says it; null for the game itself. */
  readonly said: readonly { readonly key: number; readonly text: string; readonly from: string | null }[];
}

/** What a play needs from the walk it is played on. */
export interface WalkGameHost {
  readonly scene: THREE.Scene;
  readonly drawing: WalkPlayHost;
  readonly parts: WalkPlay;
  /** Whether links at these elements are still being read. Some things a rule can work, such as breakers, appear only then. */
  readingLinks?(ids: Iterable<string>): boolean;
  /** Hear what people use and what moves, once each. Returns what stops it. */
  hear(listener: (event: UseEvent) => void): () => void;
  readonly wardrobe?: Wardrobe | undefined;
  /** The model as it is now, by id. */
  elements(): Readonly<Record<string, BimElement>>;
  /** Put every part people used back where the model has it. */
  resetParts(): void;
  /** Put the walker's feet here in the scene. `yaw` null: facing as they are. */
  stand(feet: Place, yaw: number | null): void;
  /** Where the walker stands right now, `stand` included. Null when they don't. */
  pose(): WalkPose | null;
  /** Dress the walker as this part type; null for what they chose themselves. */
  dress(typeId: string | null): void;
  /** Light the view like this, over how it is saved. Null: as it was before the game. */
  light(atmosphere: ViewAtmosphere | null): void;
  /** Hold the light steady and change it slowly, for a gentle play. The host keeps every change slow enough not to flash. */
  steady(on: boolean): void;
  /** Say something of this game to everyone in the walk. `runs`: as the one who plays it for them all. */
  tell?(said: string, runs: boolean): void;
  /** What stands near here, in the scene. Without it nothing people carry is stood up. */
  near?(x: number, z: number, radius: number): THREE.Object3D[];
  /** What leans somewhere now, for walkers to meet and climb. */
  leaning?(meshes: readonly THREE.Mesh[]): void;
  /** What the project measures in. Absent: as a new one does. */
  units?(): UnitSystem;
  /** Everyone else in the walk now. */
  others?(): Iterable<OtherWalker>;
  /** Whether that one came in by a guest link; "" for this walker. */
  guest?(connection: string): boolean;
}

export interface WalkGameControls {
  /** The game's names with nothing behind them in this model, in words. */
  readonly missing: readonly string[];
  /** Play in this role, with NPCs in the ones nobody takes. Null watches. It begins a round when there is none, or the last one is over. */
  begin(role: string | null): void;
  /** Nothing sudden, loud or flashing on this screen. Everyone in the round chooses for themselves, at any time. */
  gentle(on: boolean): void;
  /** Stop playing: watch while others in the walk play, else leave the game and go on walking. */
  end(): void;
  /** Someone changed the game. A round that is on goes on in the new one. Returns what `missing` says of it. */
  change(game: WalkGame): readonly string[];
  dispose(): void;
}

const standing = ({ parts, places, aisles }: BoundWalkGame) => JSON.stringify([[...parts], [...places], aisles]);
const feetOf = (at: Place): RunPoint => ({ ...sceneToKernel(at), z: at.y / MM });
/** Which way someone turned like this in the scene looks, in plan. */
const facing = (yaw: number) => ({ x: -Math.sin(yaw), y: Math.cos(yaw) });
/** Names a page or a round for as long as it lasts. Nothing is kept under it. */
const shortId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => (byte % 36).toString(36)).join("");

/** Forward is -Z in the scene, which is north in the model. */
const yawTo = (heading: { readonly x: number; readonly y: number }) => Math.atan2(-heading.x, heading.y);
const yawOf = (turnDeg: number) => THREE.MathUtils.degToRad(turnDeg - 90);

/**
 * A saved game played on this screen. The rules are the kernel's
 * `WalkGamePlay`; this feeds it where people stand and what they use, and
 * draws the NPCs, the markers and the things people carry. Everyone in the
 * walk is in the same round (the kernel's `WalkRound`), which one of their
 * pages plays. Alone it is a round nobody else hears. It never edits the model.
 *
 * A frame costs the open objectives, the NPCs and what is being carried.
 */
export class WalkGameRun {
  readonly group = new THREE.Group();
  private readonly round: WalkRound;
  /** Who the walker is in the play, and in which round. */
  private seat: string | null = null;
  private seatedIn = "";
  /** The play the NPCs are drawn for, as it stood. */
  private cast: { readonly play: WalkGamePlay; readonly revision: number } | null = null;
  /** Where what the game names stood when the play was made. On every page in the round, whichever plays it. */
  private bound: BoundWalkGame | null = null;
  private stands = "";
  /** Whose use of something is being heard now, when it is someone else's. */
  private hand: string | null = null;
  private readonly npcs = new Map<string, ReturnType<typeof avatar>>();
  private readonly beacons: WalkBeacon[] = [];
  private readonly carried = new Map<string, CarriedPart>();
  /** The arm the walker has each thing in, while they have several. */
  private readonly arms = new Map<string, -1 | 1>();
  private readonly feet = new Map<string, WalkFoot>();
  /** The game changed how the walk is lit. */
  private lit = false;
  private calm = false;
  /** NPCs this person doesn't see now. */
  private readonly unseen = new Set<string>();
  private readonly spare = new THREE.Vector3();
  private readonly toItem = new THREE.Vector3();
  private camera: THREE.Camera | null = null;
  private gesture: { at: number; hold: HandHold; points: NonNullable<NonNullable<WalkThrow["handling"]>["follow"]> } | null = null;
  private pose: WalkPose | null = null;
  private lastPenalty: WalkGameView["lastPenalty"] = null;
  private said: { readonly key: number; readonly text: string; readonly from: string | null; left: number }[] = [];
  private saidCount = 0;
  private signs: { readonly sign: WalkSign; readonly role: string | null }[] = [];
  private sounds: WalkSounds | null = null;
  private shownRevision = -1;
  private shownSecond = -1;
  private readonly drawing: WalkPlayHost;
  private readonly parts: WalkPlay;
  private readonly unhear: () => void;
  /** Gives up what the game's people wear, which is made and kept from when the game is here to play. */
  private costumes: readonly (() => void)[] = [];

  constructor(private readonly host: WalkGameHost, private game: WalkGame, private readonly report: (view: WalkGameView | null) => void) {
    this.drawing = host.drawing;
    this.parts = host.parts;
    this.group.name = "Walk game";
    this.group.visible = false;
    host.scene.add(this.group);
    const { parts } = this;
    this.unhear = host.hear((event) => {
      const other = this.hand !== null && event.cause === "peer" ? this.round.seatOf(this.hand) : null;
      this.play?.heard(other === null ? event : { ...event, cause: "used" }, other ?? this.seat);
    });
    this.round = new WalkRound(game, {
      fresh: () => {
        this.clear();
        this.sounds = new WalkSounds(this.calm);
        const bound = bindWalkGame(this.game, host.elements());
        this.bound = bound;
        this.stands = standing(bound);
        return new WalkGamePlay(this.game, bound, { parts: parts.play });
      },
      reset: () => {
        // What is drawn elsewhere goes back first.
        this.clear();
        host.resetParts();
      },
      send: (said, runs) => host.tell?.(said, runs),
      guest: (connection) => host.guest?.(connection) ?? false,
      ready: () => !host.readingLinks?.(this.names()),
    }, shortId(), shortId);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.looked);
    parts.allows = (id, useId) => !this.locked(id, useId, true);
    this.costumes = this.claimed(game);
  }

  private claimed({ roles }: WalkGame): (() => void)[] {
    const { wardrobe } = this.host;
    return [...new Set(roles.map((role) => role.avatar))].flatMap((worn) => {
      const type = wardrobe?.wearable(worn);
      return wardrobe && type ? [wardrobe.claim(type)] : [];
    });
  }

  private get play(): WalkGamePlay | null {
    return this.round.now();
  }

  /** A hidden page gets no frames, so someone else's goes on with the round. */
  private readonly looked = () => this.round.hide(document.hidden, performance.now());

  missing(): readonly string[] {
    return bindWalkGame(this.game, this.host.elements()).missing;
  }

  begin(role: string | null): void {
    this.round.begin(role, performance.now());
    const { play } = this;
    if (!play) return;
    this.draft(play);
    this.sit(play);
    this.show();
  }

  /** Someone changed the game. A round that is on goes on in the new one. */
  change(game: WalkGame): void {
    this.game = game;
    // The new game's first: most are the same.
    const before = this.costumes;
    this.costumes = this.claimed(game);
    for (const giveUp of before) giveUp();
    this.round.change(game, performance.now());
  }

  /** This person's own choice: nobody else's game changes with it. */
  gentle(on: boolean): void {
    if (on === this.calm) return;
    this.calm = on;
    this.host.steady(on);
    if (!this.play) return;
    this.sounds?.dispose();
    this.sounds = new WalkSounds(on);
    if (this.lit) this.host.light(this.play.lighting(on));
  }

  /** What someone else in the walk says of this game. */
  heard(connection: string, said: string, runs: boolean): void {
    this.round.hear(connection, said, runs, performance.now());
  }

  left(connection: string): void {
    this.round.gone(connection, performance.now());
  }

  /** The walker walks alone from now on. The others go on without them, and they with a copy of their own. */
  part(others: Iterable<OtherWalker>): void {
    const now = performance.now();
    this.round.hide(true, now);
    this.round.hide(false, now);
    for (const { connection } of [...others]) this.round.gone(connection, now);
  }

  /** While `act` runs, what is used is used by someone else in the walk. */
  by(connection: string, act: () => void): void {
    this.hand = connection;
    try {
      act();
    } finally {
      this.hand = null;
    }
  }

  /** Someone to look at for each role an NPC plays now. People come and go halfway. */
  private draft(play: WalkGamePlay): void {
    const revision = play.revision();
    if (this.cast?.play === play && this.cast.revision === revision) return;
    this.cast = { play, revision };
    const here = new Set<string>();
    for (const one of play.players()) {
      if (!one.npc) continue;
      const npc = play.npc(one.id);
      here.add(one.id);
      if (this.npcs.has(one.id)) continue;
      const look = this.game.roles.find((r) => r.id === one.role)?.avatar;
      const [x, y, z] = npc ? kernelToScene(npc.at.x, npc.at.y, npc.at.z) : [0, 0, 0];
      const body = avatar({
        id: `npc-${one.id}`, name: `NPC · ${one.name}`,
        pose: { x, y, z, yaw: npc ? yawTo(npc.heading) : 0, pitch: 0, eyeHeight: NPC_EYE_M, ...(look !== undefined ? { avatar: look } : {}) },
      }, 0, this.host.wardrobe);
      body.root.name = `${one.name} (NPC)`;
      // Here already, so it is dressed when a rule brings it in.
      body.root.visible = npc !== null;
      this.npcs.set(one.id, body);
      this.group.add(body.root);
    }
    for (const [id, body] of this.npcs) {
      if (here.has(id)) continue;
      body.dispose();
      this.npcs.delete(id);
    }
  }

  /** The walker got a seat, or lost it. */
  private sit(play: WalkGamePlay): void {
    const seat = this.round.seat();
    const id = this.round.round();
    if (seat === this.seat && id === this.seatedIn) return;
    this.seat = seat;
    this.seatedIn = id;
    const role = seat === null ? undefined : this.game.roles.find((r) => r.id === walkRoleOf(seat));
    this.host.dress(role?.avatar ?? null);
    const start = role && bindWalkGame(this.game, this.host.elements()).places.get(role.start);
    if (seat === null || !start || play.secondsPlayed() > BEGINNING_SECONDS) return;
    // Facing the way the start says, or else the first thing to do.
    const first = play.marks(seat)[0]?.at;
    const ahead = first && Math.hypot(first.x - start.at.x, first.y - start.at.y) > 1 ? { x: first.x - start.at.x, y: first.y - start.at.y } : null;
    this.stand(start.at, start.faces ? yawOf(start.turnDeg ?? 0) : ahead && yawTo(ahead));
  }

  private stand(at: RunPoint, yaw: number | null): void {
    const [x, y, z] = kernelToScene(at.x, at.y, at.z);
    this.host.stand({ x, y, z }, yaw);
  }

  /** The elements the game names. */
  names(): Iterable<string> {
    return Object.values(this.game.bindings.parts ?? {}).filter((id) => id !== null);
  }

  /** Why the walker can't use a part now, in the game's words. Null when they can. */
  refusal(partId: string, interactionId: string): string | null {
    return this.seat === null ? null : this.play?.refusal(this.seat, partId, interactionId) ?? null;
  }

  /** Whether something keeps this from the walker's hand now. `tried`: they pressed the key, so say why. */
  locked(id: string, useId: string, tried: boolean): boolean {
    const refused = this.refusal(id, useId);
    if (refused !== null && tried) {
      this.say(refused, null, this.round.tried(id, useId, performance.now()) ? 8 : 3);
    }
    // What the design keeps shut isn't locked, and looks like anything else until someone tries it.
    return refused !== null && (tried || !this.play?.stopOf(id, useId, this.seat ?? undefined));
  }

  end(): void {
    const began = this.play !== null;
    if (!began && !this.round.opening()) return;
    this.round.stop(performance.now());
    if (this.play) this.show();
    else if (began) this.shut();
  }

  private shut(): void {
    this.gesture = null;
    this.clear();
    this.host.dress(null);
    this.host.resetParts();
    this.report(null);
  }

  /** Advance one frame. True while the game draws something that moves. */
  step(pose: WalkPose | null, camera: THREE.Camera, dt: number, deferFrame = false, elapsed = dt): boolean {
    this.camera = camera;
    this.pose = pose;
    const was = this.play?.playing() ?? false;
    this.feet.clear();
    if (pose) this.feet.set("", { ...feetOf(pose), facing: facing(pose.yaw), air: pose.stance === "air" });
    for (const { connection, feet, root } of this.host.others?.() ?? []) this.feet.set(connection, { ...feetOf(feet), facing: facing(root.rotation.y) });
    const effects = this.round.step(elapsed, this.feet, performance.now());
    const { play } = this;
    if (!play) {
      // Whoever was last to play stopped.
      if (this.cast) this.shut();
      return was;
    }
    this.draft(play);
    const mine = effects.filter((effect) => walkIsFor(effect, this.calm));
    const heard = ({ type }: WalkGameEffect) => type === "sound" || type === "say";
    for (const effect of mine) if (!heard(effect)) this.draw(effect);
    this.sit(play);
    // Heard from where the walker is once this moment has moved them. Another page's words and sounds come before its moves.
    for (const effect of mine) if (heard(effect)) this.draw(effect);
    this.sounds?.follow();
    const talking = this.said.length > 0 || this.signs.length > 0;
    if (this.hush(dt, camera)) this.shownSecond = -1;
    for (const [id, body] of this.npcs) this.pace(play, id, body, camera, dt, deferFrame);
    this.hold(play);
    this.mark(play, dt);
    if (play.revision() !== this.shownRevision || Math.floor(play.secondsPlayed()) !== this.shownSecond) this.show();
    return was || talking;
  }

  /** Only the drawing changes. What the walker hears and can use still goes by their eyes. */
  frame(camera: THREE.Camera): void {
    for (const body of this.npcs.values()) body.frame(camera);
    for (const { sign } of this.signs) sign.frame(camera);
  }

  /** The prompt for a part the walker faces, saying so when a lock keeps it shut. */
  prompted(prompt: WalkPrompt | null): WalkPrompt | null {
    // A lock can prevent boarding, but must never prevent getting off.
    if (prompt?.interactionId === DRIVE_USE_ID && this.parts.driving() !== null) return prompt;
    if (!prompt || !this.locked(prompt.partId, prompt.interactionId, false)) return prompt;
    const { text: _shown, ...rest } = prompt;
    return { ...rest, action: WALK_LOCKED };
  }

  /** What E would do with a thing people carry, before anything else the walker faces. Null leaves E to the parts and doors. */
  facing(): WalkPrompt | null {
    const { play, seat, camera } = this;
    if (!play || seat === null || !camera) return null;
    const holding = play.carriedBy(seat);
    const stood = this.leanAhead();
    if (stood) return stood.prompt;
    const down = holding && (() => this.prompt(holding, "Set down", this.thing(holding.partId).center));
    if (down && play.wantedHere(seat)) return down();
    const spec = holding && play.throwSpec(seat, holding.partId);
    if (holding && spec && (this.pose?.pitch ?? 0) > (spec.handling ? -55 * Math.PI / 180 : LOOKING_DOWN_RAD)) {
      const direction = camera.getWorldDirection(this.spare);
      const pitch = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1)));
      const action = releaseFor(spec, pitch);
      return { ...this.prompt(holding, action, this.thing(holding.partId).center), interactionId: "toss",
        text: action + " · " + holding.name + " · " + Math.round(pitch) + "°" };
    }
    const seen = (item: ReachedItem) => this.aimed(item, camera) !== null;
    const near = play.reachable(seat, seen);
    const more = near && this.aimed(near, camera);
    if (near && more) return this.prompt(near, "Pick up", more);
    const over = play.tooMuch(seat, seen);
    const left = over && this.aimed(over, camera);
    if (over && left) return { ...this.prompt(over, "Pick up", left), text: carryRefusalText(over.name, over.refusal, this.host.units?.()), idle: true };
    return down && (this.pose?.pitch ?? 0) <= LOOKING_DOWN_RAD ? down() : null;
  }

  /** Where the long thing the walker has would stand against what they look up at, and what to say of it. */
  private leanAhead(): { readonly prompt: WalkPrompt; readonly spot: LeanSpot } | null {
    const { play, seat, pose } = this;
    if (!play || seat === null || !pose || !this.host.near || pose.pitch < LOOKING_UP_RAD) return null;
    const held = play.allCarriedBy(seat).find(({ partId }) => this.thing(partId).lean);
    const lean = held && this.thing(held.partId).lean;
    const spot = lean && findLean(this.host.near(pose.x, pose.z, LEAN_NEAR_M), pose, pose.yaw, lean);
    if (!held || !spot) return null;
    const prompt = this.prompt(held, "Stand up", spot.touches);
    const [problem] = spot.leaning.problems.filter(({ why }) => !spot.stands || why !== "room");
    const says = problem ? leanProblemText(held.name, problem, this.host.units?.()) : spot.stands ? null : `There is no floor for ${held.name} to stand on`;
    // One that is too short still stands. Whoever does it is told first.
    return { spot, prompt: says === null ? prompt : { ...prompt, text: spot.stands ? `Stand up · ${says}` : says, idle: !spot.stands } };
  }

  /** The middle of something that lies there, when the walker looks at it. */
  private aimed(near: { readonly partId: string; readonly at: RunPoint }, camera: THREE.Camera): THREE.Vector3 | null {
    const thing = this.thing(near.partId);
    // One with nothing to see is taken from the spot it lies on.
    const center = thing.drawn() ? thing.center : new THREE.Vector3(...kernelToScene(near.at.x, near.at.y, near.at.z));
    this.toItem.subVectors(center, camera.position);
    const depth = camera.getWorldDirection(this.spare).dot(this.toItem);
    return depth <= 0 || this.toItem.addScaledVector(this.spare, -depth).length() > AIM_M ? null : center;
  }

  /** Pick up or set down what `facing` says. Null when it says nothing. */
  use(): WalkPartUse | null {
    const { play, seat } = this;
    const prompt = this.facing();
    const at = this.feet.get("");
    if (!prompt || !play || seat === null || !at) return null;
    const now = performance.now();
    const spot = this.leanAhead()?.spot;
    // Too heavy for anyone, too short, or no room for its foot: they found it by trying.
    if (spot ? spot.leaning.problems.length > 0 : prompt.idle && play.tooMuch(seat, ({ partId }) => partId === prompt.partId)?.refusal.alone) this.round.tried(prompt.partId, undefined, now);
    if (prompt.idle) return null;
    if (prompt.interactionId === "toss" && this.camera) {
      const aim = this.camera.getWorldDirection(this.spare);
      const heading = THREE.MathUtils.radToDeg(Math.atan2(-aim.z, aim.x));
      const pitch = THREE.MathUtils.radToDeg(Math.atan2(aim.y, Math.hypot(aim.x, aim.z)));
      const spec = play.throwSpec(seat, prompt.partId);
      if (!spec || !this.round.toss(prompt.partId, at, heading, pitch, now)) return null;
      if (spec.handling) this.followThrough(play.secondsPlayed(), releaseFor(spec, pitch), spec.handling);
      return { prompt, state: 0, local: true };
    }
    const stands = spot?.stands;
    if (stands) return this.round.leanIt(prompt.partId, at, stands, now) ? { prompt, state: 0, local: true } : null;
    if (play.allCarriedBy(seat).some(({ partId }) => partId === prompt.partId)) return this.round.putDown(prompt.partId, at, now) ? { prompt, state: 0, local: true } : null;
    // Something kept where it is looks like anything else until someone tries it.
    const kept = play.stopOnTaking(seat, prompt.partId);
    if (kept) this.say(kept.say, null, 8);
    return this.round.pickUp(prompt.partId, at, now) && !kept ? { prompt, state: 0, local: true } : null;
  }

  private followThrough(at: number, release: Release, h: NonNullable<WalkThrow["handling"]>): void {
    const down = release === "Dribble";
    const points = release === "Throw" ? h.follow : [
      { seconds: 0, aheadMm: 330, belowMm: 350, sideMm: 140 },
      { seconds: 0.14, aheadMm: down ? 450 : 610, belowMm: down ? 680 : 270, sideMm: 140 },
      { seconds: 0.32, aheadMm: 400, belowMm: 400, sideMm: 140 },
    ];
    if (!points) return;
    const hold: HandHold = { frame: new THREE.Object3D(), seconds: Infinity, carried: true, contact: 0.06,
      grip: { kind: "push", at: new THREE.Vector3(), out: new THREE.Vector3(0, down ? 1 : 0, down ? 0 : 1),
        along: new THREE.Vector3(1, 0, 0), radius: 0.04 } };
    this.gesture = { at, points, hold };
  }

  private movingHand(pose: WalkPose, now: number): Held | null {
    const motion = this.gesture;
    if (!motion) return null;
    const { points, hold, at } = motion;
    const t = now - at;
    const i = points.findIndex(p => p.seconds >= t);
    if (t < 0 || i < 0) {
      this.gesture = null;
      return null;
    }
    const a = points[Math.max(0, i - 1)], b = points[i];
    if (!a || !b) return null;
    const u = i ? (t - a.seconds) / (b.seconds - a.seconds) : 0;
    const lerp = (x: number, y: number) => THREE.MathUtils.lerp(x, y, u) / 1000;
    hold.frame.rotation.y = pose.yaw;
    hold.frame.position.set(lerp(a.sideMm, b.sideMm), -lerp(a.belowMm, b.belowMm), -lerp(a.aheadMm, b.aheadMm))
      .applyQuaternion(hold.frame.quaternion);
    hold.frame.position.x += pose.x;
    hold.frame.position.y += pose.y + pose.eyeHeight;
    hold.frame.position.z += pose.z;
    hold.frame.updateMatrixWorld();
    return [null, hold];
  }

  /** What the walker's hands hold of what they carry, brought along to where they stand now. Null with nothing in them. */
  holding(pose: WalkPose | null): Held | null {
    const { play, seat } = this;
    if (!play || seat === null || !pose) return null;
    const all = play.allCarriedBy(seat);
    if (all.length === 0) return this.movingHand(pose, play.secondsPlayed());
    this.gesture = null;
    const arms = this.armsFor(all);
    let [left, right]: Held = [null, null];
    for (const { partId, hands } of all) {
      const thing = this.thing(partId);
      // Hidden or deleted while in hand: nothing to hold until it is drawn again.
      if (!thing.drawn()) continue;
      thing.stow(hands === 0);
      const [l, r] = thing.carry(pose, arms.get(partId) ?? 0);
      if (hands === 0) continue;
      left ??= l;
      right ??= r;
    }
    return [left, right];
  }

  /** Which arm has each thing. One alone is held as it is made to be; with more, each keeps the arm it began in. */
  private armsFor(all: readonly { readonly partId: string; readonly hands: number }[]): ReadonlyMap<string, -1 | 1> {
    const single = all.filter(({ hands }) => hands === 1);
    for (const id of [...this.arms.keys()]) if (!single.some(({ partId }) => partId === id)) this.arms.delete(id);
    if (single.length + all.filter(({ hands }) => hands > 1).length < 2) this.arms.clear();
    else for (const { partId } of single) if (!this.arms.has(partId)) this.arms.set(partId, [...this.arms.values()].includes(1) ? -1 : 1);
    return this.arms;
  }

  /** How far the game says voices carry to someone standing here. Undefined when it doesn't say, or the round is over. */
  hearing(feet: Place): WalkHearing | undefined {
    return this.play?.playing() ? this.carries(feet) : undefined;
  }

  private carries(feet: Place): WalkHearing | undefined {
    return this.bound ? hearingAt(this.game, this.bound, sceneToPoint(feet)) : undefined;
  }

  /** Whether someone carried this part off, so it is not where the model has it. */
  moved(id: string): boolean {
    return this.carried.get(id)?.away() ?? false;
  }

  /** The model was drawn again: hide the still copy of whatever is being carried or was set down somewhere new. */
  redraw(): void {
    // Something the game names was moved, added or deleted.
    if (this.play && standing(bindWalkGame(this.game, this.host.elements())) !== this.stands) {
      const held = this.seat === null ? [] : this.play.allCarriedBy(this.seat);
      this.change(this.game);
      for (const { partId, name } of held) if (!this.host.elements()[partId]) this.say(`${name} is no longer visible in the model.`, null, 4);
    }
    const mine = new Map((this.seat === null ? [] : this.play?.allCarriedBy(this.seat) ?? []).map((held) => [held.partId, held]));
    for (const [id, before] of this.carried) {
      const away = before.away();
      const held = mine.get(id), name = held?.name, inHand = held !== undefined;
      const next = away || inHand ? new CarriedPart(this.drawing, id) : null;
      if (next?.drawn()) {
        if (away) next.follow(before, this.group);
        else next.lift(this.group, this.pose?.yaw ?? 0, (held?.hands ?? 0) > 1);
        this.carried.set(id, next);
      } else if (next && inHand) {
        // Keep the round intact. An undo can restore the drawing and its grip on the next redraw.
        if (away) this.say(`${name} is no longer visible in the model.`, null, 4);
        this.carried.set(id, next);
      } else {
        next?.dispose(false);
        this.carried.delete(id);
      }
      before.dispose(false);
    }
    this.lean();
  }

  dispose(): void {
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.looked);
    this.round.hide(true, performance.now());
    this.clear();
    for (const giveUp of this.costumes) giveUp();
    this.costumes = [];
    if (this.calm) this.host.steady(false);
    this.host.dress(null);
    this.unhear();
    this.parts.allows = null;
    this.group.removeFromParent();
  }

  private clear(): void {
    this.cast = null;
    // Rebinding twice within one second can produce the same revision on two different plays.
    this.shownRevision = -1;
    this.seat = null;
    this.seatedIn = "";
    this.lastPenalty = null;
    this.said = [];
    for (const { sign } of this.signs) sign.dispose();
    this.signs = [];
    this.sounds?.dispose();
    this.sounds = null;
    if (this.lit) this.host.light(null);
    this.lit = false;
    this.unseen.clear();
    for (const body of this.npcs.values()) body.dispose();
    this.npcs.clear();
    for (const beacon of this.beacons) beacon.dispose();
    this.beacons.length = 0;
    for (const thing of this.carried.values()) thing.dispose(true);
    this.carried.clear();
    this.lean();
  }

  private show(): void {
    const { play } = this;
    if (!play) return;
    this.shownRevision = play.revision();
    this.shownSecond = Math.floor(play.secondsPlayed());
    this.report({ status: play.status(), role: play.players().find((one) => one.id === this.seat)?.role ?? null, seat: this.seat, others: this.round.others(), waits: this.round.waits(), lastPenalty: this.lastPenalty, said: this.said.map(({ key, text, from }) => ({ key, text, from })) });
  }

  private say(text: string, from: string | null, seconds: number): void {
    this.said = [...this.said, { key: ++this.saidCount, text, from, left: seconds }].slice(-MAX_SAID);
    this.shownSecond = -1;
  }

  /** Let words go when their time is up. True when what is on the screen changed. */
  private hush(dt: number, camera: THREE.Camera): boolean {
    const before = this.said.length;
    for (const line of this.said) line.left -= dt;
    this.said = this.said.filter((line) => line.left > 0);
    this.signs = this.signs.filter(({ sign, role }) => {
      const body = role === null ? undefined : this.npcs.get(role)?.root.position;
      if (body) sign.root.position.set(body.x, body.y + SPEECH_AT_M, body.z);
      const up = sign.step(dt, camera);
      if (!up) sign.dispose();
      return up;
    });
    return this.said.length !== before;
  }

  /** How far the walker's eyes are from a place in the scene. */
  private away(at: Place): number {
    return this.camera ? this.camera.position.distanceTo(this.spare.set(at.x, at.y, at.z)) : 0;
  }

  /** How a sound at a place in the model reaches the walker on this page, whoever's page plays the round. */
  private reaches(at: RunPoint): Heard {
    const pose = this.host.pose();
    return pose ? heardFrom(listenerOf(pose), at, hearingRange(this.carries(pose), GAME_SOUND_RANGE)) : { volume: 1, balance: 0 };
  }

  private speak(effect: Extract<WalkGameEffect, { type: "say" }>): void {
    if (effect.role !== undefined && this.unseen.has(effect.role)) return;
    const speaker = effect.role === undefined ? undefined : this.npcs.get(effect.role);
    const at = effect.at ? kernelToScene(effect.at.x, effect.at.y, effect.at.z) : null;
    const where = at ? { x: at[0], y: at[1] + SIGN_AT_M, z: at[2] } : speaker ? speaker.root.position : null;
    if (where) {
      const sign = new WalkSign(effect.text, effect.seconds);
      sign.root.position.set(where.x, where.y, where.z);
      this.group.add(sign.root);
      this.signs.push({ sign, role: speaker && !at ? effect.role ?? null : null });
      if (this.signs.length > MAX_SIGNS) this.signs.shift()?.sign.dispose();
      if (this.away(where) > HEARD_M) return;
    }
    this.say(effect.text, speaker ? this.play?.players().find((one) => one.id === effect.role)?.name ?? null : null, effect.seconds);
  }

  private draw(effect: WalkGameEffect): void {
    switch (effect.type) {
      case "say":
        this.speak(effect);
        return;
      case "sound": {
        const { at } = effect;
        this.sounds?.play(effect.sound, at ? () => this.reaches(at) : null);
        return;
      }
      case "move":
        if (effect.role === this.seat) this.stand(effect.at, effect.turnDeg === undefined ? null : yawOf(effect.turnDeg));
        else {
          // There at once, not gliding across the room.
          const body = this.npcs.get(effect.role)?.root;
          body?.position.set(...kernelToScene(effect.at.x, effect.at.y, effect.at.z));
          if (body && effect.turnDeg !== undefined) body.rotation.y = yawOf(effect.turnDeg);
        }
        return;
      case "look":
        this.host.light(effect.atmosphere);
        this.lit = true;
        return;
      case "pick":
        this.thing(effect.partId).lift(this.group, this.yawOf(effect.role), this.play?.allCarriedBy(effect.role).some(({ partId, hands }) => partId === effect.partId && hands > 1));
        this.lean();
        if (effect.role === this.seat && this.thing(effect.partId).lean) this.say(`Look up at a wall or an edge to stand ${this.play?.carriedBy(effect.role)?.name ?? "it"} against it.`, null, 6);
        return;
      case "drop": {
        const [x, y, z] = kernelToScene(effect.at.x, effect.at.y, effect.at.z);
        const thing = this.thing(effect.partId);
        // Someone who comes in halfway never saw it picked up.
        if (!thing.away()) thing.lift(this.group, 0);
        thing.stow(false);
        if (effect.leans) thing.leans(x, y, z, yawOf(effect.leans.turnDeg), effect.leans.tiltDeg);
        else if (thing.lean) thing.lay(x, y, z, this.yawOf(effect.role));
        else thing.put(x, y, z, undefined, effect.spin);
        this.lean();
        return;
      }
      case "penalty": {
        const spec = this.game.penalties?.find((p) => p.id === effect.penaltyId);
        this.lastPenalty = spec ? { label: spec.label, points: effect.points } : null;
        return;
      }
      default:
    }
  }

  /** Tell the walk what leans where, when that changed. */
  private lean(): void {
    this.host.leaning?.([...this.carried.values()].flatMap((thing) => thing.collider() ?? []));
  }

  /** How something people stood up is climbed, when that is what a ray hit. */
  climbable({ object }: THREE.Intersection): ClimbedPart | null {
    for (const thing of this.carried.values()) {
      const climbed = thing.climbed(object);
      if (climbed) return climbed;
    }
    return null;
  }

  private thing(partId: string): CarriedPart {
    const known = this.carried.get(partId);
    if (known) return known;
    // Not drawn yet: ask again next time.
    const thing = new CarriedPart(this.drawing, partId);
    if (thing.drawn()) this.carried.set(partId, thing);
    return thing;
  }

  private prompt(thing: { readonly partId: string; readonly name: string }, action: string, at: THREE.Vector3): WalkPrompt {
    return { partId: thing.partId, interactionId: "carry", name: thing.name, action, at: at.clone() };
  }

  private yawOf(seat: string): number {
    if (seat === this.seat) return this.pose?.yaw ?? 0;
    const npc = this.npcs.get(seat);
    if (npc) return npc.root.rotation.y;
    for (const { connection, root } of this.host.others?.() ?? []) if (this.round.seatOf(connection) === seat) return root.rotation.y;
    return 0;
  }

  private pace(play: WalkGamePlay, id: string, body: ReturnType<typeof avatar>, camera: THREE.Camera, dt: number, deferFrame: boolean): void {
    const npc = play.npc(id);
    if (!npc || !walkIsFor(npc, this.calm)) {
      this.unseen.add(id);
      body.hide();
      body.dress(dt);
      return;
    }
    const [x, y, z] = kernelToScene(npc.at.x, npc.at.y, npc.at.z);
    body.target = { ...body.target, x, y, z, yaw: yawTo(npc.heading) };
    // Back in the game: there at once.
    if (this.unseen.delete(id)) body.root.position.set(x, y, z);
    body.step(dt, camera, null, deferFrame);
  }

  /** What NPCs and other people hold goes with them. The walker's goes with their hands. */
  private hold(play: WalkGamePlay): void {
    const holds = ({ position: { x, y, z }, rotation: { y: yaw } }: THREE.Object3D, seat: string) => {
      const all = play.allCarriedBy(seat);
      const inHand = all.filter(({ hands }) => hands > 0);
      for (const { partId, hands } of all) {
        const thing = this.thing(partId);
        thing.stow(hands === 0);
        if (thing.lean) {
          thing.carry({ x, y, z, yaw, eyeHeight: DEFAULT_WALKER_BODY.eyeHeightMm * MM });
          continue;
        }
        const ahead = .5 + Math.max(thing.size.x, thing.size.z) / 2;
        // Two things go beside each other, further ones over them.
        const n = inHand.findIndex((one) => one.partId === partId);
        const side = inHand.length > 1 && n >= 0 ? (n % 2 === 0 ? 1 : -1) * (0.05 + thing.size.x / 2) : 0;
        thing.put(x - Math.sin(yaw) * ahead + Math.cos(yaw) * side, y + NPC_HOLDS_AT_M + Math.floor(Math.max(0, n) / 2) * 0.3, z - Math.cos(yaw) * ahead - Math.sin(yaw) * side, yaw);
      }
    };
    for (const [id, { root }] of this.npcs) holds(root, id);
    for (const { connection, root } of this.host.others?.() ?? []) {
      const seat = this.round.seatOf(connection);
      if (seat !== null) holds(root, seat);
    }
    this.holding(this.pose);
  }

  /** A marker on each thing the walker can do now: on the thing to fetch until they have it, then on where it goes. */
  private mark(play: WalkGamePlay, dt: number): void {
    const { seat, pose } = this;
    if (seat === null) return;
    let used = 0;
    for (const { at, radiusMm, sizeMm } of play.marks(seat)) {
      let beacon = this.beacons[used];
      if (!beacon) {
        beacon = new WalkBeacon(DEFAULT_WALK_RADIUS_MM);
        this.beacons.push(beacon);
        this.group.add(beacon.group);
      }
      used++;
      beacon.size(sizeMm ? Math.min(sizeMm.x, sizeMm.y) / 2 : radiusMm ?? DEFAULT_WALK_RADIUS_MM);
      beacon.group.position.set(...kernelToScene(at.x, at.y, at.z));
      const { x, z } = beacon.group.position;
      beacon.step(dt, 1.35, pose ? Math.hypot(pose.x - x, pose.z - z) : undefined);
    }
    this.beacons.forEach((beacon, i) => { beacon.group.visible = i < used; });
  }
}
