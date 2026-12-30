import { sizeLabel, sizeWidth } from "../rules";
import type { RunSize } from "../types";

/**
 * What to do about a branch its trunk can't take. A gravity branch flows into its trunk, so "make the branch smaller"
 * would cut a drain down in the direction of flow: there the pipe it joins has to grow, from the join down.
 */
export function branchSizeAdvice(branch: RunSize, trunk: RunSize, gravity: boolean, otherwise: string): string {
  if (!gravity || sizeWidth(branch) <= sizeWidth(trunk) + 0.5) return otherwise;
  return `a pipe that drains by gravity can't get smaller in the direction of flow, so don't reduce the branch. Make the pipe it joins ${sizeLabel(branch)} from there down, or join a pipe that size or larger`;
}

/** Why an elbow at an open end can't change size here, and what to do. `falls`: the flow goes out of that end into the route. */
export function turnSizeAdvice(label: string, from: RunSize, to: RunSize, gravity: boolean, falls: boolean): string {
  if (gravity && falls && sizeWidth(to) < sizeWidth(from) - 0.5) {
    return `A pipe that drains by gravity can't get smaller in the direction of flow; ${label} is ${sizeLabel(from)}, so go on from it at ${sizeLabel(from)} or larger`;
  }
  if (gravity && !falls && sizeWidth(to) > sizeWidth(from) + 0.5) {
    return `A pipe that drains by gravity can't get smaller in the direction of flow. Enlarge the downstream pipe at ${label} to ${sizeLabel(to)} or larger before joining it`;
  }
  return `An elbow right at ${label} has to be its size; route straight out first to change size`;
}
