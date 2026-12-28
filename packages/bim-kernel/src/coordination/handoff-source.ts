// SPDX-License-Identifier: Apache-2.0
import { measureIn, type Kind, type Measure, type UnitCode } from "@permitzip/bim-units";
import { CONTENT_DIGEST_RE } from "../authorship/canonical";
import { isLiveElement } from "../store";
import type { ModelState } from "../types";

/**
 * Engineering handoff reads point at saved source records. The pin is checked
 * against the digest stored on a `drawing_underlay`; the file itself is never
 * opened or interpreted. Every read (scripts, add-ons, Showcase) uses this one
 * check, so `sha384` and `sha512` pins behave the same everywhere.
 */

/** Exact saved model to read, when a handoff is tied to an already reviewed snapshot. */
export interface HandoffSnapshot {
  readonly modelId: string;
  readonly revision: number;
}

/** An authored fact refers to a particular saved source and position within it. */
export interface HandoffSourcePin {
  readonly underlayId: string;
  readonly digest: string;
  readonly locator: string;
}

export type HandoffSourceReceipt = Readonly<HandoffSourcePin & {
  readonly status: "pinned" | "stale" | "missing" | "unverified";
  readonly page?: number;
}>;

export interface HandoffValue<K extends Kind = Kind> {
  readonly kind: K;
  readonly value: number;
  readonly unit: UnitCode;
}

/** Check the saved source pointer, not the physical file or interpretation of its contents. */
export function handoffSourceReceipt(model: ModelState, pin: HandoffSourcePin): HandoffSourceReceipt {
  const receipt = { underlayId: pin.underlayId, digest: pin.digest, locator: pin.locator };
  if (!CONTENT_DIGEST_RE.test(pin.digest) || !pin.locator.trim()) return { ...receipt, status: "unverified" };
  const record = Object.hasOwn(model.elements, pin.underlayId) ? model.elements[pin.underlayId] : undefined;
  if (!isLiveElement(record) || record.kind !== "drawing_underlay") return { ...receipt, status: "missing" };
  const source = record.source;
  if (!source?.ref?.trim() || !source.provider?.trim() || !source.sourceDigest || !CONTENT_DIGEST_RE.test(source.sourceDigest)) return { ...receipt, status: "unverified" };
  return { ...receipt, status: source.sourceDigest === pin.digest ? "pinned" : "stale", ...(source.page === undefined ? {} : { page: source.page }) };
}

/** Read an explicitly typed quantity in its named reporting unit. A wrong kind is never converted. */
export function handoffValue<K extends Kind>(value: Measure | undefined, kind: K, unit: UnitCode): HandoffValue<K> | undefined {
  if (value?.kind !== kind || !Number.isFinite(value.value)) return undefined;
  const number = measureIn(value, unit);
  return Number.isFinite(number) ? { kind, value: number, unit } : undefined;
}
