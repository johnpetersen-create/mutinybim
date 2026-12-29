// SPDX-License-Identifier: Apache-2.0
import { isLiveElement } from "../store";
import { asElementId, type BimElement, type ElementId } from "../types";

type Elements = Readonly<Record<string, BimElement>>;

export function live(elements: Elements, id: string): BimElement | undefined {
  const el = elements[id];
  return el?.id === id && isLiveElement(el) ? el : undefined;
}

export function typeIdOf(el: BimElement | undefined): ElementId | null {
  if (!el) return null;
  const raw: unknown = (el as { readonly typeId?: unknown }).typeId;
  return typeof raw === "string" && raw.length > 0 ? asElementId(raw) : null;
}

export function text(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

export function labelOf(el: BimElement | undefined, id: string): string {
  if (!el) return id;
  if (el.kind === "part_type") return text(el.definition.familyName) ?? text(el.definition.typeName) ?? id;
  const field = (key: string): string | null => { const v: unknown = Reflect.get(el, key); return text(v); };
  return field("mark") ?? field("name") ?? field("label") ?? id;
}
