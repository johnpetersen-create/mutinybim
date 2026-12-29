import { bindModelPacks, MissingAddOnsError, PackSet, type MissingAddOnsPolicy, type Pack } from "@permitzip/bim-kernel/packs";
import { installModelSetupHost, isModelSetupRecordId, modelSetupOf, pinnedPacks, resolveModelSetup, type ModelSettings, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";

/**
 * Add-ons this model server can load beyond the first-party trades: the
 * opt-in add-ons it read at start (`MUTINYBIM_OPT_IN_ADDONS`, `opt-in.ts`),
 * the same list the script runner was built with. Structural (round 14) and
 * Civil are first-party (on in every model). A listed add-on is available,
 * not on: a model gets it only by pinning it or switching it on.
 */
let installed: readonly Pack[] = [];
let missingPolicy: MissingAddOnsPolicy = "open";

/** This server's add-ons beyond the first-party trades. */
export function installedPacks(): readonly Pack[] {
  return installed;
}

/** Sets the server's opt-in add-ons; once, at start, before any model is served. */
export function setInstalledPacks(packs: readonly Pack[]): void {
  installed = packs;
}

/** How this server handles a model that uses an add-on it lacks (`"open"` default or `"refuse"`). */
export function missingAddOnsSetting(): MissingAddOnsPolicy {
  return missingPolicy;
}

/** Sets the server's missing-add-on policy (`MUTINYBIM_MISSING_ADDONS`); once, at start. */
export function setMissingAddOnsPolicy(policy: MissingAddOnsPolicy): void {
  missingPolicy = policy;
}

let firstPartyInstalled = false;

/**
 * The first-party add-ons (Electrical, Plumbing and gas, Mechanical, Fire
 * protection): every model opens with them, whatever it pins. Once per
 * process, with this server's add-on list registered as the kernel's
 * model-state binder, so a command on a model with add-on switches or pinned
 * firm disciplines runs with the set its own state names.
 */
export function ensureFirstPartyAddOns(): void {
  if (firstPartyInstalled) return;
  installFirstPartyAddOns();
  installModelSetupHost(() => installed, {
    onProblem: (modelId, resolved) => console.error("[bim-authority] model uses add-ons this server doesn't have; opening it without them", { modelId, missing: resolved.missing, firmProblems: resolved.firmProblems }),
  });
  firstPartyInstalled = true;
}

/**
 * Bind a model to the packs it pins, so its commands, warm-up and schedule
 * reads see exactly those add-ons and no other firm's. When `policy` is
 * `"refuse"`, any missing pin throws `MissingAddOnsError` without binding the
 * model; otherwise (`"open"`, default) it is logged and the model opens with
 * built-ins only for it.
 */
export function bindServedModelPacks(
  modelId: string,
  settings: ModelSettings,
  installed: readonly Pack[] = installedPacks(),
  policy: MissingAddOnsPolicy = missingPolicy,
): void {
  ensureFirstPartyAddOns();
  const { chosen, missing } = pinnedPacks(settings.packs ?? [], installed);
  if (missing.length > 0 && policy === "refuse") throw new MissingAddOnsError(missing);
  const set = PackSet.create(chosen);
  if (missing.length > 0) console.error("[bim-authority] model uses add-ons this server doesn't have; opening it without them", { modelId, missing });
  bindModelPacks(modelId, set);
}

/**
 * Rebind a served model from its head: its pins plus its own add-on
 * switches and pinned firm disciplines. Call on open and after every commit
 * whose changeset touches a setup record (`setup-addon:` / `setup-discipline:`
 * ids), so reads by id (graph, warm-up, schedules) see the switch.
 */
export function bindServedModelState(
  head: Pick<ModelState, "modelId" | "settings" | "elements" | "connections">,
  installed: readonly Pack[] = installedPacks(),
  policy: MissingAddOnsPolicy = missingPolicy,
): void {
  ensureFirstPartyAddOns();
  const setup = modelSetupOf(head);
  if (!setup.hasEntries) {
    bindServedModelPacks(head.modelId, head.settings, installed, policy);
    return;
  }
  const { set, missing, firmProblems } = resolveModelSetup(setup, installed);
  if (missing.length > 0 && policy === "refuse") throw new MissingAddOnsError(missing);
  if (missing.length > 0 || firmProblems.length > 0) console.error("[bim-authority] model uses add-ons this server doesn't have; opening it without them", { modelId: head.modelId, missing, firmProblems });
  bindModelPacks(head.modelId, set);
}

/** Whether a committed change touched a model's setup (so the server rebinds it). */
export function touchesModelSetup(changedIds: Iterable<string>): boolean {
  for (const id of changedIds) if (isModelSetupRecordId(id)) return true;
  return false;
}
