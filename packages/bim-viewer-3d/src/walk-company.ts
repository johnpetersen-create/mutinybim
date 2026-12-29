import { standAt } from "@permitzip/bim-kernel";
import { DEFAULT_GAME_WALK_CONFIG, type GameWalkController } from "./game-walk";
import type { WalkPose, WalkTogether } from "./walk-together";

/** A followed person sends 12 positions a second. Easing between them hides the steps. */
const EASE_RATE = 10;
/** Further than this in one update is a jump to another place, not a walk. */
const JUMP_M = 4;
/** Someone who stopped walking a moment ago may only be on a slow line. Counts frames, so a page still loading keeps waiting. */
const LOST_S = 5;
const FRAME_S = 0.1;
const NEAREST_LAST = 2;
/** A meeting arrival should stay near the host. Each trial sweeps a body in 10 cm steps. */
const BESIDE_MM = 4000;
const PATHS_PER_FRAME = 4;
const SEARCH_MS = 5;

/** `moved`: they took the view back. `lost`: the other person stopped walking. `over`: something else took its place. */
export type FollowEnd = "moved" | "lost" | "over";

interface Following {
  readonly id: string;
  readonly ended: (why: FollowEnd) => void;
  view: WalkPose | null;
  missing: number;
}

/**
 * Being with someone in Walk: coming to where they stand, and seeing what they see.
 * Both wait for that person's next position, which arrives within about a second.
 */
export class WalkCompany {
  private following: Following | null = null;
  private coming: { readonly id: string; readonly place: number; waited: number; search?: Generator<void> } | null = null;
  private landing = false;

  /** See what this person sees, until `stop`, a movement key, or they stop walking. */
  follow(id: string, ended: (why: FollowEnd) => void): () => void {
    this.endFollow("over");
    this.landing = false;
    const following: Following = { id, ended, view: null, missing: 0 };
    this.following = following;
    this.coming = null;
    return () => {
      if (this.following !== following) return;
      this.following = null;
      this.landing = true;
    };
  }

  /** Stand near this person, facing them. Give each person their own `place` (1, 2, 3…) so nobody stands in anybody. */
  come(id: string, place: number): void {
    this.endFollow("over");
    this.coming = { id, place, waited: 0 };
  }

  /** Before the walk's own step. Returns true when the view changed. */
  step(walk: GameWalkController, together: WalkTogether | null, dt: number): boolean {
    const frame = Math.min(dt, FRAME_S);
    if (this.coming) {
      if (walk.isSteering() || (this.coming.waited += frame) > LOST_S) this.coming = null;
      else {
        const to = together?.poseOf(this.coming.id);
        if (to) {
          this.coming.search ??= beside(walk, to, this.coming.place);
          if (this.coming.search.next().done) this.coming = null;
          return true;
        } else if (this.coming.search) this.coming = null;
      }
    }
    if (this.landing) {
      this.landing = false;
      walk.letDown();
    }
    const { following } = this;
    if (!following) return false;
    if (walk.isSteering()) {
      this.endFollow("moved");
      return false;
    }
    const to = together?.poseOf(following.id);
    if (!to) {
      if ((following.missing += frame) > LOST_S) this.endFollow("lost");
      return false;
    }
    following.missing = 0;
    following.view = following.view ? eased(following.view, to, dt) : to;
    walk.adopt(following.view);
    return true;
  }

  /** The walk is over. */
  end(): void {
    this.coming = null;
    this.endFollow("over");
    this.landing = false;
  }

  private endFollow(why: FollowEnd): void {
    const { following } = this;
    if (!following) return;
    this.following = null;
    this.landing = true;
    following.ended(why);
  }
}

/** The spots everyone starts a walk on, round this person instead of the middle of a room, and only where a body can walk to from them. */
function* beside(walk: GameWalkController, to: WalkPose, place: number): Generator<void> {
  const standing = { ...to, stance: undefined, eyeHeight: DEFAULT_GAME_WALK_CONFIG.eyeHeightM };
  const center = { x: to.x * 1000, y: -to.z * 1000 };
  const wanted = place + NEAREST_LAST;
  const clear: { x: number; y: number }[] = [];
  let deadline = performance.now() + SEARCH_MS;
  let paths = 0;
  for (let n = 1; ; n++) {
    const spot = standAt(center, n, () => true);
    if (spot === center || Math.hypot(spot.x - center.x, spot.y - center.y) > BESIDE_MM) break;
    if (paths >= PATHS_PER_FRAME || (paths > 0 && performance.now() >= deadline)) {
      // Never show the partial path of a failed sweep. Movement or leaving cancels the search.
      walk.adopt(standing);
      yield;
      deadline = performance.now() + SEARCH_MS;
      paths = 0;
    }
    paths++;
    walk.adopt(standing);
    if (!walk.walkTo(spot.x / 1000, -spot.y / 1000)) continue;
    clear.push(spot);
    if (clear.length === wanted) return walk.face(to.x, to.z);
  }
  // The nearest spots are close enough for a head to fill the view, so they go last.
  // Recheck the fallback as the building may have changed between frames.
  const fallback = clear[wanted - clear.length - 1];
  if (fallback && (paths >= PATHS_PER_FRAME || performance.now() >= deadline)) {
    walk.adopt(standing);
    yield;
  }
  walk.adopt(standing);
  if (fallback && walk.walkTo(fallback.x / 1000, -fallback.y / 1000)) walk.face(to.x, to.z);
  else if (fallback) walk.adopt(standing);
}

function eased(from: WalkPose, to: WalkPose, dt: number): WalkPose {
  if (Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) > JUMP_M) return to;
  const a = 1 - Math.exp(-EASE_RATE * dt);
  const mix = (p: number, q: number) => p + (q - p) * a;
  const turn = to.yaw - from.yaw;
  return {
    x: mix(from.x, to.x), y: mix(from.y, to.y), z: mix(from.z, to.z),
    yaw: from.yaw + Math.atan2(Math.sin(turn), Math.cos(turn)) * a,
    pitch: mix(from.pitch, to.pitch),
    eyeHeight: mix(from.eyeHeight, to.eyeHeight),
    stance: to.stance,
  };
}
