import * as THREE from "three";
import {
  bindWalkGame,
  DEFAULT_WALKER_BODY,
  DEFAULT_WALK_RADIUS_MM,
  GAME_SOUND_RANGE,
  heardFrom,
  hearingAt,
  hearingRange,
  WALK_LOCKED,
  WalkGamePlay,
  walkRoleOf,
  WalkRound,
  type BimElement,
  type BoundWalkGame,
  type Heard,
  type RunPoint,
  type UseEvent,
  type WalkGame,
  type WalkGameEffect,
  type WalkGameStatus,
  type WalkHearing,
} from "@permitzip/bim-kernel";
import { kernelToScene, MM, sceneToKernel, sceneToPoint } from "./coords";
import type { Wardrobe } from "./walk-avatars";
import { WalkBeacon } from "./walk-beacon";
import { CarriedPart } from "./walk-carried";
import type { Held } from "./walk-grip";
import { type WalkPartUse, type WalkPlay, type WalkPlayHost, type WalkPrompt } from "./walk-play";
import { WalkSign } from "./walk-sign";
import { WalkSounds } from "./walk-sounds";
import { avatar, listenerOf, type OtherWalker, type WalkPose } from "./walk-together";

type Place = { readonly x: number; readonly y: number; readonly z: number };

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
  /** Say something of this game to everyone in the walk. `runs`: as the one who plays it for them all. */
  tell?(said: string, runs: boolean): void;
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
  /** Stop playing: watch while others in the walk play, else leave the game and go on walking. */
  end(): void;
  /** Someone changed the game. A round that is on goes on in the new one. Returns what `missing` says of it. */
  change(game: WalkGame): readonly string[];
  dispose(): void;
}

const standing = ({ parts, places, aisles }: BoundWalkGame) => JSON.stringify([[...parts], [...places], aisles]);
const feetOf = (at: Place): RunPoint => ({ ...sceneToKernel(at), z: at.y / MM });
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
  private readonly feet = new Map<string, RunPoint>();
  private readonly spare = new THREE.Vector3();
  private readonly toItem = new THREE.Vector3();
  private camera: THREE.Camera | null = null;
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
        this.sounds = new WalkSounds();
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
    this.round.change(game, performance.now());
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
      const npc = play.npc(one.id);
      if (!npc) continue;
      here.add(one.id);
      if (this.npcs.has(one.id)) continue;
      const look = this.game.roles.find((r) => r.id === one.role)?.avatar;
      const [x, y, z] = kernelToScene(npc.at.x, npc.at.y, npc.at.z);
      const body = avatar({
        id: `npc-${one.id}`, name: `NPC · ${one.name}`,
        pose: { x, y, z, yaw: yawTo(npc.heading), pitch: 0, eyeHeight: NPC_EYE_M, ...(look !== undefined ? { avatar: look } : {}) },
      }, 0, this.host.wardrobe);
      body.root.name = `${one.name} (NPC)`;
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

  /** Whether a lock keeps something from the walker's hand now. `tried`: they pressed the key, so say why. */
  locked(id: string, useId: string, tried: boolean): boolean {
    const refused = this.refusal(id, useId);
    if (refused !== null && tried) this.say(refused, null, 3);
    return refused !== null;
  }

  end(): void {
    const began = this.play !== null;
    if (!began && !this.round.opening()) return;
    this.round.stop(performance.now());
    if (this.play) this.show();
    else if (began) this.shut();
  }

  private shut(): void {
    this.clear();
    this.host.dress(null);
    this.host.resetParts();
    this.report(null);
  }

  /** Advance one frame. True while the game draws something that moves. */
  step(pose: WalkPose | null, camera: THREE.Camera, dt: number): boolean {
    this.camera = camera;
    this.pose = pose;
    const was = this.play?.playing() ?? false;
    this.feet.clear();
    if (pose) this.feet.set("", feetOf(pose));
    for (const { connection, feet } of this.host.others?.() ?? []) this.feet.set(connection, feetOf(feet));
    const effects = this.round.step(dt, this.feet, performance.now());
    const { play } = this;
    if (!play) {
      // Whoever was last to play stopped.
      if (this.cast) this.shut();
      return was;
    }
    this.draft(play);
    const heard = ({ type }: WalkGameEffect) => type === "sound" || type === "say";
    for (const effect of effects) if (!heard(effect)) this.draw(effect);
    this.sit(play);
    // Heard from where the walker is once this moment has moved them. Another page's words and sounds come before its moves.
    for (const effect of effects) if (heard(effect)) this.draw(effect);
    this.sounds?.follow();
    const talking = this.said.length > 0 || this.signs.length > 0;
    if (this.hush(dt, camera)) this.shownSecond = -1;
    for (const [id, body] of this.npcs) this.pace(play, id, body, camera, dt);
    this.hold(play);
    this.mark(play, dt);
    if (play.revision() !== this.shownRevision || Math.floor(play.secondsPlayed()) !== this.shownSecond) this.show();
    return was || talking;
  }

  /** The prompt for a part the walker faces, saying so when a lock keeps it shut. */
  prompted(prompt: WalkPrompt | null): WalkPrompt | null {
    if (!prompt || !this.locked(prompt.partId, prompt.interactionId, false)) return prompt;
    const { text: _shown, ...rest } = prompt;
    return { ...rest, action: WALK_LOCKED };
  }

  /** What E would do with a thing people carry, before anything else the walker faces. Null leaves E to the parts and doors. */
  facing(): WalkPrompt | null {
    const { play, seat, camera } = this;
    if (!play || seat === null || !camera) return null;
    const holding = play.carriedBy(seat);
    if (holding) {
      if (!play.wantedHere(seat) && (this.pose?.pitch ?? 0) > LOOKING_DOWN_RAD) return null;
      return this.prompt(holding, "Set down", this.thing(holding.partId).center);
    }
    const near = play.reachable(seat);
    if (!near) return null;
    const { center } = this.thing(near.partId);
    this.toItem.subVectors(center, camera.position);
    const depth = camera.getWorldDirection(this.spare).dot(this.toItem);
    if (depth <= 0 || this.toItem.addScaledVector(this.spare, -depth).length() > AIM_M) return null;
    return this.prompt(near, "Pick up", center);
  }

  /** Pick up or set down what `facing` says. Null when it says nothing. */
  use(): WalkPartUse | null {
    const { play, seat } = this;
    const prompt = this.facing();
    const at = this.feet.get("");
    if (!prompt || !play || seat === null || !at) return null;
    const now = performance.now();
    return (play.carriedBy(seat) ? this.round.putDown(prompt.partId, at, now) : this.round.pickUp(prompt.partId, at, now)) ? { prompt, state: 0, local: true } : null;
  }

  /** What the walker's hands hold of what they carry, brought along to where they stand now. Null with nothing in them. */
  holding(pose: WalkPose | null): Held | null {
    const { play, seat } = this;
    const carried = play && seat !== null ? play.carriedBy(seat) : null;
    return carried && pose && this.thing(carried.partId).carry(pose);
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
      const held = this.seat === null ? null : this.play.carriedBy(this.seat);
      this.change(this.game);
      if (held && !this.host.elements()[held.partId]) this.say(`${held.name} is no longer visible in the model.`, null, 4);
    }
    for (const [id, before] of this.carried) {
      const away = before.away();
      const next = away ? new CarriedPart(this.drawing, id) : null;
      if (next?.drawn()) {
        next.follow(before, this.group);
        this.carried.set(id, next);
      } else {
        next?.dispose(false);
        this.carried.delete(id);
      }
      before.dispose(false);
    }
  }

  dispose(): void {
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.looked);
    this.round.hide(true, performance.now());
    this.clear();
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
    for (const body of this.npcs.values()) body.dispose();
    this.npcs.clear();
    for (const beacon of this.beacons) beacon.dispose();
    this.beacons.length = 0;
    for (const thing of this.carried.values()) thing.dispose(true);
    this.carried.clear();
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
        return;
      case "pick":
        this.thing(effect.partId).lift(this.group, this.yawOf(effect.role));
        return;
      case "drop": {
        const [x, y, z] = kernelToScene(effect.at.x, effect.at.y, effect.at.z);
        const thing = this.thing(effect.partId);
        // Someone who comes in halfway never saw it picked up.
        if (!thing.away()) thing.lift(this.group, 0);
        thing.put(x, y, z);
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

  private thing(partId: string): CarriedPart {
    let thing = this.carried.get(partId);
    if (!thing) this.carried.set(partId, (thing = new CarriedPart(this.drawing, partId)));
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

  private pace(play: WalkGamePlay, id: string, body: ReturnType<typeof avatar>, camera: THREE.Camera, dt: number): void {
    const npc = play.npc(id);
    if (npc) {
      const [x, y, z] = kernelToScene(npc.at.x, npc.at.y, npc.at.z);
      body.target = { ...body.target, x, y, z, yaw: yawTo(npc.heading) };
    }
    body.step(dt, camera);
  }

  /** What NPCs and other people hold goes with them. The walker's goes with their hands. */
  private hold(play: WalkGamePlay): void {
    const holds = ({ position: { x, y, z }, rotation: { y: yaw } }: THREE.Object3D, partId: string | null | undefined) => {
      if (!partId) return;
      const thing = this.thing(partId);
      const ahead = .5 + Math.max(thing.size.x, thing.size.z) / 2;
      thing.put(x - Math.sin(yaw) * ahead, y + NPC_HOLDS_AT_M, z - Math.cos(yaw) * ahead, yaw);
    };
    for (const [id, { root }] of this.npcs) holds(root, play.npc(id)?.carrying);
    for (const { connection, root } of this.host.others?.() ?? []) {
      const seat = this.round.seatOf(connection);
      if (seat !== null) holds(root, play.carriedBy(seat)?.partId);
    }
    this.holding(this.pose);
  }

  /** A marker on each thing the walker can do now: on the thing to fetch until they have it, then on where it goes. */
  private mark(play: WalkGamePlay, dt: number): void {
    const { seat } = this;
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
      beacon.step(dt, 1.35);
    }
    this.beacons.forEach((beacon, i) => { beacon.group.visible = i < used; });
  }
}
