import { CONTENT_DIGEST_RE, type ModelState } from "@permitzip/bim-kernel";
import { measureIn, type Kind, type Measure, type UnitCode } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorkingWithTouched, sliceOf } from "./working";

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

/** Handoffs attest to read data, not a model that the same script has just proposed. */
export function savedHandoff<T>(
  ctx: ScriptContext,
  name: string,
  expected: HandoffSnapshot | undefined,
  read: (model: ModelState) => T,
): T {
  const slice = sliceOf(ctx);
  return onWorkingWithTouched(ctx, name, (model, touched) => {
    if (!slice || touched.length > 0 || slice.revision !== model.revision || slice.modelId !== model.modelId) {
      throw new ScriptRunError(`Run ${name} on a saved model without proposing edits in the same script.`);
    }
    if (expected !== undefined && (expected.modelId !== model.modelId || expected.revision !== model.revision)) {
      throw new ScriptRunError(`The saved model or revision changed. Review the current revision before preparing ${name}.`);
    }
    return read(model);
  });
}

/** Check the saved source pointer, not the physical file or interpretation of its contents. */
export function handoffSource(model: ModelState, pin: HandoffSourcePin): HandoffSourceReceipt {
  const receipt = { underlayId: pin.underlayId, digest: pin.digest, locator: pin.locator };
  if (!CONTENT_DIGEST_RE.test(pin.digest) || !pin.locator.trim()) return { ...receipt, status: "unverified" };
  const record = model.elements[pin.underlayId];
  if (record?.kind !== "drawing_underlay") return { ...receipt, status: "missing" };
  const source = record.source;
  if (!source.sourceDigest || !CONTENT_DIGEST_RE.test(source.sourceDigest)) return { ...receipt, status: "unverified" };
  return { ...receipt, status: source.sourceDigest === pin.digest ? "pinned" : "stale", ...(source.page === undefined ? {} : { page: source.page }) };
}

/** Read an explicitly typed quantity in its named reporting unit. A wrong kind is never converted. */
export function handoffValue<K extends Kind>(value: Measure | undefined, kind: K, unit: UnitCode): HandoffValue<K> | undefined {
  if (value?.kind !== kind || !Number.isFinite(value.value)) return undefined;
  const number = measureIn(value, unit);
  return Number.isFinite(number) ? { kind, value: number, unit } : undefined;
}
