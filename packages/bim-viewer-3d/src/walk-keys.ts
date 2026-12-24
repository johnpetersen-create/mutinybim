/**
 * The keys that walk the 3D camera (`ModelViewer3D.setWalk`), by
 * `KeyboardEvent.code`: the physical key, whatever the keyboard layout, Caps
 * Lock or Shift say. Three-free, so the Building Model surface can route the
 * keys before the 3D view exists.
 *
 * Walking is a mode the person enters and leaves, because these letters are
 * the editor's tool shortcuts the rest of the time (D routes, S splits).
 */
export type WalkKey = "forward" | "back" | "left" | "right" | "up" | "down";

const primary = {
  forward: "KeyW",
  back: "KeyS",
  left: "KeyA",
  right: "KeyD",
  up: "KeyE",
  down: "KeyQ",
} as const;
const WALK_KEYS: ReadonlyMap<string, WalkKey> = new Map(
  Object.entries(primary).map(([direction, code]) => [code, direction as WalkKey] as const),
);

/** The key that starts a walk: the one that then walks forward, so holding it walks at once. */
export const WALK_START_CODE = primary.forward;

/** Which way a pressed key walks (W A S D on the ground plane, E up, Q down); null for any other key. */
export function walkKeyOf(code: string): WalkKey | null {
  return WALK_KEYS.get(code) ?? null;
}

// The guest, meeting and editor HUDs describe the same physical controls.
// Arrow keys are always available alongside the primary movement keys.
export const GAME_WALK_ACTIONS = {
  jump: "Space",
  sprint: ["ShiftLeft", "ShiftRight"] as readonly [string, string],
  crouch: "KeyC",
} as const;

function keyLabel(code: string): string {
  return code.replace(/^Key/, "").replace(/^(Shift|Control|Alt)(Left|Right)$/, "$1");
}

const move =
  [primary.forward, primary.left, primary.back, primary.right].map(keyLabel).join("") + " / Arrows";
const jump = keyLabel(GAME_WALK_ACTIONS.jump);
const sprint = keyLabel(GAME_WALK_ACTIONS.sprint[0]);
const crouch = keyLabel(GAME_WALK_ACTIONS.crouch);
const descend = keyLabel(primary.down);

export const GAME_WALK_HELP = {
  move,
  jump,
  sprint,
  crouch,
  ground: `${move} to move · ${jump} to jump · Double-tap ${jump} to fly`,
  flight: `${sprint} to boost · ${jump} to rise · ${descend} to descend · Double-tap ${jump} to land`,
} as const;
