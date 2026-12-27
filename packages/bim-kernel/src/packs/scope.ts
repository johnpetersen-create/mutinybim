/**
 * Which pack set is in force while kernel code runs.
 *
 * A host binds each open model to its set (`bindModelPacks`); the edit
 * spine, derived passes, lint and schedules run inside `withModelPacks`.
 * Code that reads an extension point calls `activePackSet()`. The scope is
 * synchronous on purpose: the kernel never awaits, and a callback that
 * returns a promise is refused, because the set would be gone by the time
 * the promise resolved.
 *
 * Outside any scope the built-in set is in force, which is exactly the
 * behaviour before packs existed.
 *
 * The same scope says which model is being read (`modelInForce`), for what a
 * host holds per model and code far below the entry point needs: the mesh
 * files loaded for it (`part-model/mesh-file.ts`).
 */
import { BUILTIN_PACK_SET, packScopeEpoch, type PackSet } from "./set";
import type { ModelState } from "../types";

let current: PackSet | null = null;
// Non-null only while a model-aware reader chose its default scope.
let defaultModel: ModelPackState | null = null;
const byModel = new Map<string, PackSet>();
let modelRead: string | null = null;
let openModel: { readonly modelId: string } | null = null;

function isThenable(value: unknown): boolean {
  return typeof value === "object" && value !== null && "then" in value && typeof (value as { then: unknown }).then === "function";
}

function inScope<R>(set: PackSet | null | undefined, model: ModelPackState | null, fn: () => R): R {
  if (!set || (set === current && model === defaultModel)) return fn();
  const previous = current;
  const previousModel = defaultModel;
  const changedSet = set !== previous;
  current = set;
  defaultModel = model;
  if (changedSet) packScopeEpoch.value++;
  try {
    const result = fn();
    if (isThenable(result)) {
      const message = "[bim-kernel/packs] withPackSet callback returned a promise; the pack scope is synchronous. Re-enter withPackSet after each await.";
      console.error(message);
      throw new Error(message);
    }
    return result;
  } finally {
    current = previous;
    defaultModel = previousModel;
    if (changedSet) packScopeEpoch.value++;
  }
}

/**
 * The model being read: the innermost scope's, else the one this process says it has open (`setOpenModel`), else null.
 * Null means nothing kept for one model may be used.
 */
export function modelInForce(): string | null {
  return modelRead ?? openModel?.modelId ?? null;
}

/**
 * Run `fn` reading this model. The readers that take a model enter it themselves. A made-up state with an empty id (a
 * legend's, a table's) is a piece of the model already being read, so it keeps that one.
 */
export function withModelInForce<R>(modelId: string, fn: () => R): R {
  if (!modelId || modelId === modelRead) return fn();
  const previous = modelRead;
  modelRead = modelId;
  try {
    return fn();
  } finally {
    modelRead = previous;
  }
}

/** For a process with one person's one open model (an editor tab): the model that code outside any scope reads. A server never calls it. Returns the undo, which leaves a model opened since alone. */
export function setOpenModel(modelId: string): () => void {
  const mine = (openModel = { modelId });
  return () => {
    if (openModel === mine) openModel = null;
  };
}

/** Run `fn` with `set` in force; `null` keeps whatever is in force now. */
export function withPackSet<R>(set: PackSet | null | undefined, fn: () => R): R {
  return inScope(set, null, fn);
}

/** The set in force: the innermost scope's, else built-ins only. */
export function activePackSet(): PackSet {
  return current ?? BUILTIN_PACK_SET;
}

/** Bind an open model to its set. Rebinding replaces it. */
export function bindModelPacks(modelId: string, set: PackSet): void {
  byModel.set(modelId, set);
}

/** Forget a model's set when the host closes it. */
export function unbindModelPacks(modelId: string): void {
  byModel.delete(modelId);
}

/** The set bound to a model, or null when none is. */
export function modelPackSet(modelId: string): PackSet | null {
  return byModel.get(modelId) ?? null;
}

/** Run `fn` with the model's bound set in force (built-ins when none is bound). */
export function withModelPacks<R>(modelId: string, fn: () => R): R {
  return withModelInForce(modelId, () => withPackSet(byModel.get(modelId) ?? null, fn));
}

/** What a model-state binder reads: the model's id, settings and records (its setup entries live there). */
export type ModelPackState = Pick<ModelState, "modelId" | "settings" | "elements" | "connections">;

/**
 * Resolves the set a model state uses from the state itself (round 8: its
 * stored add-on switches and pinned firm disciplines travel in changesets).
 * Returns null for a state it has nothing to say about (no setup entries),
 * which keeps whatever the host bound by id. The host registers one
 * (`organization/setup.ts` `createModelStateBinder` over its installed packs).
 */
export type ModelStateBinder = (model: ModelPackState) => PackSet | null;

let stateBinder: ModelStateBinder | null = null;

/** Register the host's model-state binder; returns the undo (restores the previous one). */
export function setModelStateBinder(binder: ModelStateBinder | null): () => void {
  const previous = stateBinder;
  stateBinder = binder;
  return () => {
    stateBinder = previous;
  };
}

/** The set this model state resolves to: the binder's answer, else what is bound to its id, else null (built-ins). */
export function modelStatePackSet(model: ModelPackState): PackSet | null {
  return stateBinder?.(model) ?? byModel.get(model.modelId) ?? null;
}

/**
 * Run `fn` with the set this model state resolves to. Unlike
 * `withModelPacks(id)`, a command that just switched an add-on on is seen by
 * the very next command on the resulting state, with no host rebind. Does not
 * rebind the id (a preview of a switch must not leak into reads of the head);
 * hosts rebind on commit (`bindModelPacks`).
 */
export function withModelStatePacks<R>(model: ModelPackState, fn: () => R): R {
  return withModelInForce(model.modelId, () => withPackSet(modelStatePackSet(model), fn));
}

/**
 * Use the model's effective packs for a standalone reader. An explicit
 * caller scope (including built-ins only) wins; it may be narrower than
 * the model's. A nested default read of a different model resolves its
 * own set, so implicit reads do not inherit each other's add-ons.
 */
export function withDefaultModelStatePacks<R>(model: ModelPackState, fn: () => R): R {
  if ((current && !defaultModel) || model === defaultModel) return withModelInForce(model.modelId, fn);
  const set = modelStatePackSet(model);
  return withModelInForce(model.modelId, () => inScope(set ?? (current ? BUILTIN_PACK_SET : null), model, fn));
}
