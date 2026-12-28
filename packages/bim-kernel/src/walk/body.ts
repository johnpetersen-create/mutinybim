import { z } from "zod";

/** A peer that advertises this stores how a view's walkers are made (`walkProfile` past its first three fields, a guide's avatar); an older one would refuse the view. */
export const VIEW_WALKER_FEATURE = "views:walker";
/** An optional local camera preference, not a different body or shared pose. */
export const VIEW_WALK_BEHIND_FEATURE = "views:walk-behind";
/** Who people look like when they chose nobody. An older page shows them as it always has. */
export const VIEW_WALK_WEAR_FEATURE = "views:walk-wear";

export const WALKER_ABILITIES = ["fly", "sprint", "jump", "climb", "changeSpeed"] as const;
export type WalkerAbility = (typeof WALKER_ABILITIES)[number];

/** The body anyone walks a model with, and the rules it moves by. Lengths are millimetres, speeds and gravity per second. */
export interface WalkerBody {
  readonly eyeHeightMm: number;
  readonly crouchEyeHeightMm: number;
  readonly radiusMm: number;
  /** The highest riser or threshold it steps over. */
  readonly maxStepMm: number;
  /** The highest ledge it pulls itself up onto from the floor. */
  readonly ledgeMm: number;
  readonly walkMmPerSec: number;
  readonly sprintMmPerSec: number;
  readonly crouchMmPerSec: number;
  readonly ladderMmPerSec: number;
  /** How fast it leaves the floor in a jump. */
  readonly jumpMmPerSec: number;
  readonly gravityMmPerSec2: number;
  readonly abilities: Readonly<Record<WalkerAbility, boolean>>;
}

/** A standing adult at a game's pace. */
export const DEFAULT_WALKER_BODY: WalkerBody = {
  eyeHeightMm: 1650,
  crouchEyeHeightMm: 1150,
  radiusMm: 320,
  maxStepMm: 450,
  ledgeMm: 2200,
  walkMmPerSec: 3200,
  sprintMmPerSec: 9600,
  crouchMmPerSec: 1700,
  ladderMmPerSec: 1400,
  jumpMmPerSec: 3600,
  gravityMmPerSec2: 9810,
  abilities: { fly: true, sprint: true, jump: true, climb: true, changeSpeed: true },
};

const speed = z.number().finite().min(100).max(30_000).optional();
const may = z.boolean().optional();

/**
 * The body a view gives its walkers. What it leaves out is
 * `DEFAULT_WALKER_BODY`'s. `bandsMm` are the heights above the floor where it
 * is tested against walls; without them it is tested near its eyes, as a
 * standing person is. Bounded, so no client works harder for it.
 */
export const walkProfileSchema = z.object({
  eyeHeightMm: z.number().finite().positive().optional(),
  bandsMm: z.array(z.number().finite().nonnegative()).min(1).max(16).readonly().optional(),
  maxStepMm: z.number().finite().nonnegative().optional(),
  crouchEyeHeightMm: z.number().finite().min(100).max(20_000).optional(),
  radiusMm: z.number().finite().min(50).max(2000).optional(),
  ledgeMm: z.number().finite().min(0).max(5000).optional(),
  walkMmPerSec: speed,
  sprintMmPerSec: speed,
  crouchMmPerSec: speed,
  ladderMmPerSec: speed,
  jumpMmPerSec: speed,
  gravityMmPerSec2: z.number().finite().min(500).max(50_000).optional(),
  /** True starts this view's walk from behind the walker, false from their eyes. Left out: the way that person last chose. */
  startBehind: z.boolean().optional(),
  /**
   * Avatars for whoever chose none, by part type id: the model's own, a
   * built-in one or a figure the host offers. Each person keeps one of them
   * (`lookFor`). One nobody here has is passed over. Empty: the plain person.
   * Left out: the host's own.
   */
  wear: z.array(z.string().min(1).max(200)).max(16).readonly().optional(),
  abilities: z.object({ fly: may, sprint: may, jump: may, climb: may, changeSpeed: may }).strict().optional(),
}).strict().refine(({ bandsMm, maxStepMm = DEFAULT_WALKER_BODY.maxStepMm }) => !bandsMm || bandsMm.some((h) => h > maxStepMm), {
  message: "At least one walk probe must be above the step limit.",
});
export type WalkProfile = z.infer<typeof walkProfileSchema>;

/** Whether an older peer, which knows only the first three fields and wants them all, would refuse this profile. */
export function walkProfileNeedsWalker({ eyeHeightMm, bandsMm, maxStepMm, startBehind: _startBehind, wear: _wear, ...more }: WalkProfile): boolean {
  return eyeHeightMm === undefined || bandsMm === undefined || maxStepMm === undefined || Object.values(more).some((value) => value !== undefined);
}

/** The one of these looks that is this person's. It goes by who they are, so it is the same in every walk and on everyone's screen. */
export function lookFor(personId: string, looks: readonly string[]): string | undefined {
  // FNV-1a: people whose ids differ in one letter are as likely to differ as any others.
  let hash = 0x811c9dc5;
  for (let i = 0; i < personId.length; i++) hash = Math.imul(hash ^ personId.charCodeAt(i), 0x01000193) >>> 0;
  return looks[hash % looks.length];
}

/** The whole body, with what the view leaves out filled in. */
export function walkerBody(profile: WalkProfile = {}): WalkerBody {
  const std = DEFAULT_WALKER_BODY;
  const can = profile.abilities ?? {};
  return {
    eyeHeightMm: profile.eyeHeightMm ?? std.eyeHeightMm,
    crouchEyeHeightMm: profile.crouchEyeHeightMm ?? std.crouchEyeHeightMm,
    radiusMm: profile.radiusMm ?? std.radiusMm,
    maxStepMm: profile.maxStepMm ?? std.maxStepMm,
    ledgeMm: profile.ledgeMm ?? std.ledgeMm,
    walkMmPerSec: profile.walkMmPerSec ?? std.walkMmPerSec,
    sprintMmPerSec: profile.sprintMmPerSec ?? std.sprintMmPerSec,
    crouchMmPerSec: profile.crouchMmPerSec ?? std.crouchMmPerSec,
    ladderMmPerSec: profile.ladderMmPerSec ?? std.ladderMmPerSec,
    jumpMmPerSec: profile.jumpMmPerSec ?? std.jumpMmPerSec,
    gravityMmPerSec2: profile.gravityMmPerSec2 ?? std.gravityMmPerSec2,
    abilities: {
      fly: can.fly ?? std.abilities.fly,
      sprint: can.sprint ?? std.abilities.sprint,
      jump: can.jump ?? std.abilities.jump,
      climb: can.climb ?? std.abilities.climb,
      changeSpeed: can.changeSpeed ?? std.abilities.changeSpeed,
    },
  };
}
