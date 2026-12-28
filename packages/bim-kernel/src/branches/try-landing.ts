import { guard, type ExecuteResult } from "../command-core";
import { withModelStatePacks } from "../packs/scope";
import type { ModelState } from "../types";
import { landMergePart } from "./merge";

/** What `landMergePart` takes after the model. */
type LandingInput = Parameters<typeof landMergePart> extends [ModelState, ...infer Rest] ? Rest : never;

/**
 * Try a landing before anyone is asked to approve it, read as the
 * `merge_branch_part` command reads it: with the receiving model's own
 * add-ons on, and a refusal answered in its own words, never thrown. The
 * caller sets what the receiving server's peers can store
 * (`withUpgradePolicy`), as the server does for the command.
 */
export function tryLanding(receiving: ModelState, ...landing: LandingInput): ExecuteResult {
  return withModelStatePacks(receiving, () => guard(() => landMergePart(receiving, ...landing)));
}
