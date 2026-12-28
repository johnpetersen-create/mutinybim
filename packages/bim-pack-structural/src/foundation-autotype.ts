import { elementsOfKind, type BimElement, type Command, type ElementCompletion, type ElementCompletionContext, type ElementCompletionRow, type ParamValue } from "@permitzip/bim-kernel";
import { elementTypeValue } from "@permitzip/bim-pack/runtime";
import { footingThicknessMm, pileLengthMm, statedFootingThicknessMm } from "./bodies";
import { FND_HEIGHT_KEY, FND_KEYS, FND_SHAPE_KEY, FND_THICKNESS_KEY, FOUNDATION_TYPE_CLASS, foundationMarkBase, foundationMarkOf, isFoundationType, isUntouchedModelFoundationType, nextFoundationMark, suggestFoundationFamily, type FoundationFamily } from "./foundation-types";
import { footingPlanSize } from "./footing-outline";

/**
 * Every foundation is drawn with a type, so it prints a type mark and sits in a foundation schedule from the moment
 * it exists. Nothing below grade is modeled with "no type": a footing, a pile cap, a pedestal, a pier or a pile that
 * the drawing gives no type takes the type its family and size already have, or a new one in the same edit.
 *
 * Foundations are numbered by size, never one by one: twenty pads 5'-0" x 5'-0" x 2'-0" are all F5.0, whatever mark
 * each was drawn with. A type keeps the mark an engineer gives it. A size or thickness the element carries is the type's, so naming the type changes
 * nothing about the geometry. Reinforcement is never invented: it stays blank until the engineer types it.
 */

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const own = (el: BimElement, key: string): unknown => (el as { readonly values?: Readonly<Record<string, unknown>> }).values?.[key];

type Elements = Readonly<Record<string, BimElement>>;

/** What a drawn foundation is, in the terms a type states: its family, plan size and thickness or height. */
export interface FoundationShape {
  readonly family: FoundationFamily;
  readonly widthMm: number;
  /** Pad, pedestal and pile cap: the second plan side. */
  readonly depthMm: number | null;
  /** Footing and pile cap: thickness. Pedestal and pier: height. Pile: length. */
  readonly stateMm: number | null;
  readonly isPile: boolean;
}

/** The shape of an element that names no type yet, or null when it is no foundation or has no plan size. */
export function foundationShapeOf(els: Elements, el: BimElement): FoundationShape | null {
  if (el.kind !== "component") return null;
  const family = suggestFoundationFamily(els, el);
  if (!family) return null;
  const isPile = el.classId === "struct.pile" || el.category === "pile";
  const e = footingPlanSize(el.values, el.size, family === "continuous");
  const widthMm = num(e.x);
  if (widthMm === null) return null;
  const depthMm = family === "pad" || family === "pedestal" || family === "pile_cap" ? num(e.y) : null;
  const stateMm = isPile
    ? pileLengthMm(els, el)
    : family === "pedestal" || family === "pier"
      ? num(elementTypeValue(els, el, FND_HEIGHT_KEY))
      : el.classId === "struct.footing_pad"
        ? footingThicknessMm(els, el)
        : statedFootingThicknessMm(els, el);
  return { family, widthMm, depthMm, stateMm, isPile };
}

/** The values a type states for this shape: exactly what the element draws, so naming the type changes nothing. */
function typeValues(shape: FoundationShape, mark: string, el: BimElement, els: Elements): Record<string, ParamValue> {
  const values: Record<string, ParamValue> = { [FND_KEYS.family]: shape.family, [FND_KEYS.mark]: mark, [FND_KEYS.widthMm]: shape.widthMm, [FND_KEYS.source]: "model" };
  if (shape.depthMm !== null) values[FND_KEYS.depthMm] = shape.depthMm;
  if (shape.stateMm !== null) {
    if (shape.isPile) {
      values[FND_KEYS.penetrationMm] = shape.stateMm;
      values["struct.pile_length_mm"] = shape.stateMm;
    } else values[shape.family === "pedestal" || shape.family === "pier" ? FND_HEIGHT_KEY : FND_THICKNESS_KEY] = shape.stateMm;
  }
  if (shape.family === "pier" && !shape.isPile) {
    const round = elementTypeValue(els, el, FND_SHAPE_KEY);
    if (typeof round === "string") values[FND_SHAPE_KEY] = round;
  }
  return values;
}

/** Reuse only the shape the drawing would create. Two equally sized foundations
 * can have different bars, loads or notes. Those require an explicit type choice. */
function matchingType(types: readonly BimElement[], shape: FoundationShape, el: BimElement, elements: Elements): string | null {
  const expected = typeValues(shape, "", el, elements);
  const keys = Object.keys(expected);
  for (const t of types) {
    if (!isFoundationType(t) || !isUntouchedModelFoundationType(t) || !foundationMarkOf(t)) continue;
    if (t.forKinds && !t.forKinds.includes(el.kind)) continue;
    if (Object.keys(t.values ?? {}).length !== keys.length) continue;
    if (keys.every((key) => key === FND_KEYS.mark || own(t, key) === expected[key])) return t.id;
  }
  return null;
}

const familyOfPrefix: Readonly<Record<"pad" | "continuous", string>> = { pad: "F", continuous: "CF" };

/** The mark a new type takes: its family's own, from its size (F5.0, CF2.0-1.5) or counting up (PC1, PD1, P1). */
function newMark(shape: FoundationShape, used: readonly string[]): string {
  const taken = new Set(used.map((m) => m.trim().toUpperCase()));
  const base = foundationMarkBase(shape.family, { widthMm: shape.widthMm, depthMm: shape.depthMm, thicknessMm: shape.stateMm }, used);
  if (base !== null) return shape.family === "pad" || shape.family === "continuous" ? nextFoundationMark(used, base) : base;
  // A footing with no stated thickness has no size mark to build; it counts up instead of inventing one.
  const prefix = familyOfPrefix[shape.family as "pad" | "continuous"] ?? "F";
  for (let n = 1; n < 10_000; n++) if (!taken.has(`${prefix}${n}`)) return `${prefix}${n}`;
  return nextFoundationMark(used, `${prefix}1`);
}

/** The type a drawn foundation names, or a new one to add with it. Null when the element is no foundation. */
export function foundationCompletion(context: ElementCompletionContext, el: BimElement): ElementCompletion | null {
  const shape = foundationShapeOf(context.elements, el);
  if (!shape) return null;
  const types = [...elementsOfKind(context.elements, "element_type"), ...context.added].filter(isFoundationType);
  const found = matchingType(types, shape, el, context.elements);
  if (found !== null) return { type: found };
  const mark = newMark(shape, types.map(foundationMarkOf).filter((m): m is string => m !== null));
  const slug = mark.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  let id = `fnd-type-${slug}`;
  for (let n = 2; id === el.id || context.elements[id] || context.added.some((a) => a.id === id); n++) id = `fnd-type-${slug}-${n}`;
  return { type: { id, name: mark, forKinds: ["component"], classId: FOUNDATION_TYPE_CLASS, values: typeValues(shape, mark, el, context.elements) } };
}

const FOUNDATION_CLASS = /^struct\.(footing|pile|pedestal)/;

/** `kernel.element_completion`: a foundation drawn with no type names one, or adds it in the same edit. */
export const FOUNDATION_COMPLETION_ROW: ElementCompletionRow = {
  id: "structural.foundation_type",
  applies: (el) => el.kind === "component" && el.typeId === undefined && typeof el.classId === "string" && FOUNDATION_CLASS.test(el.classId),
  complete: foundationCompletion,
};

/** Reuse the same completion rules on a redrawn foundation. Never replace an
 * explicit design or change a type under other instances sharing it. */
export function planFoundationRetype(elements: Elements, id: string): Command[] {
  const el = elements[id];
  if (el?.kind !== "component" || !el.typeId) return [];
  const old = elements[el.typeId];
  if (!old || !isUntouchedModelFoundationType(old)) return [];
  const { typeId: _previous, ...untyped } = el;
  const next = foundationCompletion({ elements, added: [] }, untyped)?.type;
  if (!next || next === el.typeId) return [];
  const commands: Command[] = [];
  if (typeof next !== "string") {
    commands.push({ type: "create_element_type", typeId: next.id, name: next.name, forKinds: [...next.forKinds], ...(next.classId ? { classId: next.classId } : {}), values: { ...next.values } });
  }
  commands.push({ type: "set_element_type", elementIds: [id], typeId: typeof next === "string" ? next : next.id });
  return commands;
}
