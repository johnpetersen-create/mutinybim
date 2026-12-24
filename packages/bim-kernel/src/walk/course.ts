import type { WalkCourse } from "../view3d";
import type { WalkGame, WalkRole } from "./game";

/** The one person on a course, and the guide who walks ahead. */
export const WALK_COURSE_WALKER = "walker";
export const WALK_COURSE_GUIDE = "guide";

/**
 * A saved course (`ViewProps.walkCourse`) as the game it always was: places
 * to reach in order, with someone walking ahead. So a course and a game run
 * on the same rules, and only a game needs any of its own.
 */
export function walkCourseGame({ checkpoints, radiusMm, guide }: WalkCourse): WalkGame {
  const stop = (i: number) => `stop-${i + 1}`;
  const start = stop(0);
  const roles: WalkRole[] = [{ id: WALK_COURSE_WALKER, name: "Walker", start }];
  if (guide) roles.push({ id: WALK_COURSE_GUIDE, name: guide.name, start, npc: true, speedMmPerSec: guide.speedMmPerSec, ...(guide.avatar !== undefined ? { avatar: guide.avatar } : {}), does: [{ kind: "lead", role: WALK_COURSE_WALKER }] });
  return {
    version: 1,
    title: "Walk course",
    ordered: true,
    bindings: { places: Object.fromEntries(checkpoints.map(({ x, y, z }, i) => [stop(i), { x, y, z, radiusMm }])) },
    roles,
    objectives: checkpoints.map(({ label }, i) => ({ kind: "reach" as const, id: stop(i), label, role: WALK_COURSE_WALKER, at: stop(i) })),
  };
}
