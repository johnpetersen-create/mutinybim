/**
 * The letters a walk takes, by the key's place on the keyboard, whoever
 * handles them. Add a new one here first: what drives a part is offered only
 * the letters left over, so one press never does two things.
 */
export const WALK_LETTERS = {
  forward: "W",
  back: "S",
  left: "A",
  right: "D",
  /** Uses what is in reach, and rises in flight and in a walk of the 3D camera. */
  up: "E",
  down: "Q",
  crouch: "C",
  /** Hides and shows the list of keys. */
  help: "H",
  /** Turns your microphone on and off in a meeting. */
  microphone: "M",
  /** Shows everyone in the walk the spot you are looking at. */
  point: "P",
} as const;

type Taken = (typeof WALK_LETTERS)[keyof typeof WALK_LETTERS];

/**
 * The eight pairs of a part with the most controls it may have
 * (`MAX_DRIVE_CONTROLS`). Taking one of these letters for the walk leaves such
 * a part a control without keys. No letter is left over: give the walk's next
 * action a key that isn't a letter.
 */
const PAIRS = [["R", "F"], ["T", "G"], ["U", "J"], ["I", "K"], ["O", "L"], ["Z", "X"], ["V", "B"], ["Y", "N"]] as const;
type Free<P> = P extends readonly [infer A, infer B] ? (Extract<A | B, Taken> extends never ? P : never) : never;
export type FreeWalkPair = Free<(typeof PAIRS)[number]>;

const TAKEN: ReadonlySet<string> = new Set(Object.values(WALK_LETTERS));

/** Pairs of letters a walk leaves free, one above the other or side by side, in the order they are given out. */
export const FREE_WALK_PAIRS = PAIRS.filter((pair): pair is FreeWalkPair => !pair.some((letter) => TAKEN.has(letter)));

/**
 * Switches the light a person carries, where the view lets them have one. A
 * number, by its place on the keyboard: every pair of letters a walk leaves
 * free is one a driven part can use.
 */
export const WALK_LIGHT_KEY = { code: "Digit1", label: "1" } as const;

/** Changes between seeing from their own eyes and from behind themselves. */
export const WALK_VIEW_KEY = { code: "Digit2", label: "2" } as const;

/** Held, it opens a round window in whatever is in front of the walker and shows what the model has inside it. Let go, it closes. */
export const WALK_INSIDE_KEY = { code: "Digit3", label: "3" } as const;

/** Save the current Walk view with any completed measurement. */
export const WALK_PHOTO_KEY = { code: "Digit4", label: "4" } as const;

/** Pick an endpoint at the center of the view. */
export const WALK_MEASURE_KEY = { code: "Digit5", label: "5" } as const;

/** Save a photo and a position to the shared model, only with edit access. */
export const WALK_PROJECT_PHOTO_KEY = { code: "Digit6", label: "6" } as const;
