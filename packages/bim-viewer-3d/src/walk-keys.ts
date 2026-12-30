/**
 * The keys that walk the 3D camera (`ModelViewer3D.setWalk`), by
 * `KeyboardEvent.code`: the physical key, whatever the keyboard layout, Caps
 * Lock or Shift say. Three-free, so the Building Model surface can route the
 * keys before the 3D view exists.
 *
 * Walking is a mode the person enters and leaves, because these letters are
 * the editor's tool shortcuts the rest of the time (D routes, S splits).
 */
import { WALK_LETTERS } from "@permitzip/bim-kernel/walk-keys";

export type WalkKey = "forward" | "back" | "left" | "right" | "up" | "down";

const primary = {
  forward: `Key${WALK_LETTERS.forward}`,
  back: `Key${WALK_LETTERS.back}`,
  left: `Key${WALK_LETTERS.left}`,
  right: `Key${WALK_LETTERS.right}`,
  up: `Key${WALK_LETTERS.up}`,
  down: `Key${WALK_LETTERS.down}`,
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

/** A focused control that has its own use for the arrow keys, or a dialog over the view. */
export function arrowsBelongTo(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest('[role="toolbar"], [role="spinbutton"], [role="treegrid"], [role="slider"], [role="separator"], [role="listbox"], [role="combobox"], [role="tree"], [role="grid"], [role="menu"], [role="menubar"], [role="tablist"], [role="radiogroup"], [role="dialog"], [role="alertdialog"]') !== null;
}

export type LookKey = "left" | "right" | "up" | "down";
const LOOK_KEYS: ReadonlyMap<string, LookKey> = new Map([
  ["ArrowLeft", "left"], ["ArrowRight", "right"], ["ArrowUp", "up"], ["ArrowDown", "down"],
]);

/** Which way a pressed arrow key turns the eyes in a walk; null for any other key. */
export function lookKeyOf(code: string): LookKey | null {
  return LOOK_KEYS.get(code) ?? null;
}

/** A dialog owns its keys even when the focused control is a button. */
export function dialogOwnsWalkKey(event: KeyboardEvent): boolean {
  const target = event.target;
  return event.isComposing || (typeof Element !== "undefined" && target instanceof Element &&
    target.closest('dialog[open], [role="dialog"], [role="alertdialog"]') !== null);
}

/**
 * Whether a key pressed here is being typed as text, so a walk leaves it
 * alone. A focused button takes no letters, so those still walk.
 */
export function isTyping(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) return false;
  if (target.closest('input, textarea, select, [role="textbox"], [role="searchbox"]')) return true;
  const editable = target.closest("[contenteditable]");
  return editable !== null && editable.getAttribute("contenteditable") !== "false";
}

// The guest, meeting and editor HUDs describe the same physical controls.
// The letters move and the arrow keys look, on foot, in flight and at the wheel.
export const GAME_WALK_ACTIONS = {
  jump: "Space",
  sprint: ["ShiftLeft", "ShiftRight"] as readonly [string, string],
  crouch: `Key${WALK_LETTERS.crouch}`,
} as const;

function keyLabel(code: string): string {
  return code.replace(/^Key/, "").replace(/^(Shift|Control|Alt)(Left|Right)$/, "$1");
}

const move = [primary.forward, primary.left, primary.back, primary.right].map(keyLabel).join("");
const look = "Arrows";
const jump = keyLabel(GAME_WALK_ACTIONS.jump);
const sprint = keyLabel(GAME_WALK_ACTIONS.sprint[0]);
const crouch = keyLabel(GAME_WALK_ACTIONS.crouch);
const descend = keyLabel(primary.down);
const rise = keyLabel(primary.up);
const glide = `${rise} or ${jump} to rise · ${descend} to descend · Double-tap ${jump} to land`;

export const GAME_WALK_HELP = {
  move,
  look,
  jump,
  sprint,
  crouch,
  ground: `${move} to move · ${look} to look · ${jump} to jump · Double-tap ${jump} to fly`,
  /** Flying where sprinting is off. */
  glide,
  flight: `${sprint} to boost · ${glide}`,
} as const;
