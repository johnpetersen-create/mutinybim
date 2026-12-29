import type { BimElement, DrivePose, LiftRefusal, LoadPlace, ModelState, PartInstance } from "@permitzip/bim-kernel";

/** What a driven part would go into, found before it does. `share` of the way there is free of it. */
export interface DriveStop {
  readonly obstacleId: string;
  /** The piece of it that meets the obstacle. */
  readonly piece: string;
  readonly share: number;
  /** The load on its forks that meets it, when none of its own pieces does. */
  readonly loadId?: string;
}

/** What stands where while a truck's forks are worked, and where the driver wants them. */
export interface ForkScene {
  readonly pose: DrivePose;
  readonly upMm: number;
  valuesAt(share: number): PartInstance["values"];
  readonly nearIds: Iterable<string>;
  /** Loads that forks have moved, which are not where the model has them. */
  readonly loads: ReadonlyMap<string, LoadPlace>;
}

/** What forks do with loads, worked out exactly. Each answer says how much of the move can be made. */
export interface DriveForks {
  /** Whether it can be read exactly. One that can't is never lifted, and `under` may not find it. */
  reads(loadId: string): boolean;
  /** The first load that empty forks come up under, and where it sits on them, or why they don't lift it. */
  under(scene: ForkScene): { readonly loadId: string; readonly share: number; readonly place: LoadPlace | null; readonly refused: LiftRefusal | null; readonly coveredBy: string | null } | null;
  /** What the load on them meets, where it would stand if it were set down there, and what would be in its way. Null when it can't be told. */
  shift(scene: ForkScene, loadId: string): { readonly share: number; readonly obstacleId: string | null; readonly down: boolean; readonly standing: LoadPlace | null; readonly blockedBy: string | null } | null;
  /** Whether `under` answers for these forks and this load all through the move, so nothing need guess whether they meet. */
  vouches(scene: ForkScene, loadId: string): boolean;
}

/** Null says nothing: neither clear nor in the way. The walk's own look around still counts. */
export interface DriveCheck {
  step(from: DrivePose, to: DrivePose, values: PartInstance["values"], upMm: number, nearIds: Iterable<string>, loads?: ReadonlyMap<string, LoadPlace>): DriveStop | null;
  /** Absent or null: its forks lift nothing. */
  readonly forks?: DriveForks | null;
}

/** What to tell a driver they met: its mark, else what kind of thing it is. Never its id, which means nothing to them. */
export function metName(element: BimElement | undefined): string {
  if (!element) return "something";
  if ("mark" in element && typeof element.mark === "string" && element.mark.trim()) return element.mark;
  const words = element.kind === "slab" ? "floor slab" : element.kind.replaceAll("_", " ");
  return `${/^[aeiou]/.test(words) ? "an" : "a"} ${words}`;
}

/**
 * Reads a part someone gets on to drive, in the model as it stands. A host
 * with an exact motion check gives the viewer one (`setDriveGuard`); this
 * package knows of none, and a walk without one drives as it always has. It
 * can only stop a part sooner.
 */
export type DriveGuard = (model: ModelState, partId: string) => DriveCheck | null;

/** An optional walk-only query. All transforms are in model millimetres. */
export interface JointStep {
  readonly others?: readonly Omit<JointStep, "others" | "near">[];
  readonly id: string;
  valuesAt(share: number): PartInstance["values"];
  readonly carry?: LoadPlace["at"];
  /** No motion in this frame; the actual played placement, not its authored pose. */
  readonly stationary?: boolean;
  /** A contact already answered by the exact fork-load reader for this stroke. */
  readonly forkContact?: { readonly bodyId: string; readonly loadId: string };
  near(x: number, y: number, radiusMm: number): Iterable<string>;
}
export type JointCheck = (step: JointStep) => DriveStop | null;
