import { refuse } from "../command-core";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import { loadAnchorOf } from "../requirements/anchor";
import { loadIndexOf } from "../requirements/load-index";
import type { BimElement } from "../types";
import type { LoadPointElement } from "./types";

type Elements = Readonly<Record<string, BimElement>>;

/** What a save check sees: the load as `create_load` or `edit_load_point` would leave it, and the loads its room holds now. */
export interface LoadSaveCheckInput {
  readonly elements: Elements;
  readonly load: LoadPointElement;
  /** Loads anchored to the same space before the edit, the edited one included. Empty for any other anchor. */
  readonly roomLoads: readonly LoadPointElement[];
}

/**
 * An add-on's rule on what a saved load may replace, in words, or null to
 * allow it. Runs when a load is created, or when an edit says where a load
 * comes from (`source` or `basis`). `edit_load_point` with
 * `replaceSavedLoads: true` is the person's choice to replace it anyway.
 */
export interface LoadSaveCheckDef {
  readonly id: string;
  refusal(input: LoadSaveCheckInput): string | null;
}

export const LOAD_SAVE_CHECK_POINT = defineExtensionPoint<LoadSaveCheckDef>({ id: "kernel.load_save_check", version: 1, label: "Load save checks", idOf: (c) => c.id });

/** Refuses when an add-on keeps a load this one would replace or be added to. */
export function refuseReplacedLoad(elements: Elements, load: LoadPointElement, editing: boolean): void {
  const checks = activePackSet().items(LOAD_SAVE_CHECK_POINT);
  if (checks.length === 0) return;
  const anchor = loadAnchorOf(load);
  const roomLoads = (anchor.kind === "space" ? loadIndexOf(elements).inSpace(anchor.id) : []).flatMap((id) => {
    const el = elements[id];
    return el?.kind === "load_point" ? [el] : [];
  });
  for (const check of checks) {
    const reason = check.refusal({ elements, load, roomLoads });
    if (reason) refuse("in_use", `${reason} To replace it on purpose, ${editing ? "send" : "edit that load with"} replaceSavedLoads: true.`, roomLoads.map((l) => l.id));
  }
}
