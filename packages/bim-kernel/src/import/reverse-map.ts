import type { ObjectClass, ObjectClassIfc, Registry } from "../registry/types";
import type { ImportRuleDef } from "./rule-point";
import { UNCLASSED_OPTION, type ImportGroup, type ImportProduct } from "./types";

/**
 * The reverse class map (KERNEL-FOUNDATION §7): from a product's IFC entity,
 * predefined type and object type to the class that takes it, read from the
 * registry's `ifc` homes. A pack or library class with a home is in the map
 * the moment its pack is in the set; nothing here names an entity.
 *
 * Best first: a predefined type (or USERDEFINED object type) that matches
 * exactly, then a pack or library class over a built-in one, then the
 * deeper class. A class whose home names a different predefined type than
 * the product's is not a candidate. Only classes with a usable rule are
 * chosen; the rest are reported with the reason. A product with no
 * predefined type matches a class that names one, unless the class says its
 * predefined type is what the product is (`requiresPredefinedType`): an
 * untyped covering isn't assumed to be a ceiling.
 *
 * A class may be homed on a general entity and written as a more specific
 * one (one class covers a fitting on any run; the writer picks the entity for
 * the run). The reader says which general entities a product also is
 * (`generalEntities`), and such a class takes the product when no class with
 * a rule names the product's own entity. A class that does name it wins.
 *
 * A group of the file is matched the same way, on its own entity, and comes
 * in through the first matching class whose rule converts groups.
 *
 * A physical product of an entity no class names (or whose classes let the
 * products they don't take go, `othersUnclassed`) comes in, last of all, through the class that
 * takes the unclassed (`ObjectClassIfc.takesUnclassed`), with the choice's
 * `options.unclassed` set so its rule can say so. Never in place of a class
 * that is homed on it: a product whose class has no rule, or whose rule
 * refuses it, stays linked with that reason.
 */

/** Why a product stays linked when no class is homed on its entity and none takes the unclassed. */
export const NO_CLASS = "no class in this model takes it";


export interface ImportChoice {
  readonly cls: ObjectClass;
  readonly rule: ImportRuleDef;
  readonly fields: Readonly<Record<string, string | number | boolean>>;
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

export type ImportChoiceResult = { readonly ok: true; readonly choice: ImportChoice } | { readonly ok: false; readonly cls: ObjectClass | null; readonly reason: string };

export interface ReverseClassMap {
  /** Classes whose IFC home the product matches, best first (with or without a rule). */
  candidates(product: Pick<ImportProduct, "entity" | "predefinedType" | "objectType">): readonly ObjectClass[];
  /** The class and rule a product comes in through: a class of its own entity, else one of an entity it also is (`generalEntities`). */
  choose(product: Pick<ImportProduct, "entity" | "predefinedType" | "objectType" | "generalEntities" | "physical" | "statedClassId">): ImportChoiceResult;
  /** The class and rule that take the unclassed (`ObjectClassIfc.takesUnclassed`), or null when no class does. */
  unclassed(): ImportChoice | null;
  /** The class and rule a group of the file comes in through: the best class of its entity whose rule converts groups (`convertGroup`). */
  chooseGroup(group: Pick<ImportGroup, "entity" | "predefinedType" | "objectType">): ImportChoiceResult;
}

const UNSET = new Set(["NOTDEFINED", ""]);

function hintOf(registry: Registry, cls: ObjectClass): ObjectClassIfc | null {
  for (const id of registry.ancestors(cls.id)) {
    const hint = registry.getClass(id)?.ifc;
    if (hint) return hint;
  }
  return null;
}

function nearest<T>(registry: Registry, cls: ObjectClass, read: (c: ObjectClass) => T | undefined): T | undefined {
  for (const id of registry.ancestors(cls.id)) {
    const c = registry.getClass(id);
    const v = c ? read(c) : undefined;
    if (v !== undefined) return v;
  }
  return undefined;
}

/** Fields the class's recognition fixes with `equals` on a field of the record itself (not through a relationship). */
export function recognitionFields(registry: Registry, cls: ObjectClass): Readonly<Record<string, string | number | boolean>> {
  const where = nearest(registry, cls, (c) => c.recognize?.where) ?? [];
  const out: Record<string, string | number | boolean> = {};
  for (const cond of where) {
    if (cond.op !== "equals" || cond.path.includes(".")) continue;
    const v = cond.value;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[cond.path] = v;
  }
  return out;
}

/** The rule a class's instances come in through: its own (or an ancestor's) `ifc.import.rule`, else the rule for the kind it recognises. */
export function importRuleFor(registry: Registry, cls: ObjectClass, rules: readonly ImportRuleDef[]): ImportRuleDef | null {
  const named = nearest(registry, cls, (c) => c.ifc?.import?.rule);
  if (named !== undefined) return rules.find((r) => r.id === named) ?? null;
  const recognize = nearest(registry, cls, (c) => c.recognize);
  const kinds = [...(recognize?.partCategories?.length ? ["part"] : []), ...(recognize?.elementKinds ?? [])];
  for (const kind of kinds) {
    const rule = rules.find((r) => r.forKinds?.includes(kind));
    if (rule) return rule;
  }
  return null;
}

interface Indexed {
  readonly cls: ObjectClass;
  readonly hint: ObjectClassIfc;
  readonly rank: readonly [number, number];
}

export function reverseClassMap(registry: Registry, rules: readonly ImportRuleDef[]): ReverseClassMap {
  const byEntity = new Map<string, Indexed[]>();
  for (const cls of registry.listClasses({ includeAbstract: false })) {
    const hint = hintOf(registry, cls);
    if (!hint || hint.exportOnly) continue;
    const key = hint.entity.toUpperCase();
    const list = byEntity.get(key) ?? [];
    list.push({ cls, hint, rank: [cls.source === "builtin" ? 0 : 1, registry.ancestors(cls.id).length] });
    byEntity.set(key, list);
  }
  // The classes that take the unclassed, best first: a pack or library class over a built-in one, then the deeper.
  const unclassedHomes = registry
    .listClasses({ includeAbstract: false })
    // A specialized child can inherit its IFC entity without volunteering to take every unclassified product.
    .filter((cls) => cls.ifc?.takesUnclassed === true)
    .map((cls) => ({ cls, rank: [cls.source === "builtin" ? 0 : 1, registry.ancestors(cls.id).length] as const }))
    .sort((a, b) => b.rank[0] - a.rank[0] || b.rank[1] - a.rank[1] || (a.cls.id < b.cls.id ? -1 : a.cls.id > b.cls.id ? 1 : 0))
    .map(({ cls }) => cls);
  const ruleOf = new Map<string, ImportRuleDef | null>();
  const ruleFor = (cls: ObjectClass) => {
    if (!ruleOf.has(cls.id)) ruleOf.set(cls.id, importRuleFor(registry, cls, rules));
    return ruleOf.get(cls.id) ?? null;
  };

  const typeOf = (product: Pick<ImportProduct, "predefinedType">): string | null =>
    product.predefinedType && !UNSET.has(product.predefinedType.toUpperCase()) ? product.predefinedType.toUpperCase() : null;

  const candidates = (product: Pick<ImportProduct, "entity" | "predefinedType" | "objectType">): ObjectClass[] => {
    const list = byEntity.get(product.entity.toUpperCase()) ?? [];
    const pt = typeOf(product);
    const ot = product.objectType?.trim().toLowerCase() || null;
    const scored: Array<{ cls: ObjectClass; score: readonly [number, number, number] }> = [];
    for (const { cls, hint, rank } of list) {
      const hpt = hint.predefinedType?.toUpperCase() ?? null;
      let exact = 0;
      if (hpt === "USERDEFINED") {
        if (pt !== "USERDEFINED" || (hint.objectType && hint.objectType.toLowerCase() !== ot)) continue;
        exact = 2;
      } else if (hpt !== null) {
        if (pt !== null && pt !== hpt) continue;
        if (pt === null && hint.requiresPredefinedType) continue;
        exact = pt === hpt ? 2 : 0;
      } else if (hint.objectType) {
        // Entities such as IfcCivilElement state their specialization only in ObjectType.
        if (hint.objectType.toLowerCase() !== ot) continue;
        exact = 2;
      } else exact = 1;
      scored.push({ cls, score: [exact, rank[0], rank[1]] });
    }
    scored.sort((a, b) => b.score[0] - a.score[0] || b.score[1] - a.score[1] || b.score[2] - a.score[2] || (a.cls.id < b.cls.id ? -1 : a.cls.id > b.cls.id ? 1 : 0));
    return scored.map((s) => s.cls);
  };

  /** The first of the classes found, best first, whose rule does this, with that rule. */
  const first = (found: readonly ObjectClass[], does: (rule: ImportRuleDef) => boolean): ImportChoiceResult => {
    for (const cls of found) {
      const rule = ruleFor(cls);
      if (rule && does(rule)) return { ok: true, choice: { cls, rule, fields: recognitionFields(registry, cls), options: nearest(registry, cls, (c) => c.ifc?.import?.options) ?? {} } };
    }
    const best = found[0] ?? null;
    if (!best) return { ok: false, cls: null, reason: NO_CLASS };
    return { ok: false, cls: best, reason: `${best.label} can't be edited here yet` };
  };

  const unclassed = (): ImportChoice | null => {
    const home = first(unclassedHomes, () => true);
    return home.ok ? { ...home.choice, options: { ...home.choice.options, [UNCLASSED_OPTION]: true } } : null;
  };

  return {
    candidates,
    unclassed,
    choose(product) {
      // The class the file itself names, when that class asks for its own back and the file writes it as that class is written.
      const stated = product.statedClassId ? registry.getClass(product.statedClassId) : undefined;
      if (stated?.ifc?.importsStated && !stated.abstract && stated.ifc.entity.toUpperCase() === product.entity.toUpperCase() && typeOf(product) === (stated.ifc.predefinedType?.toUpperCase() ?? null)) {
        const own = first([stated], () => true);
        if (own.ok) return own;
      }
      // Its own entity first; then, nearest first, the more general entities it also is.
      const found = [...candidates(product), ...(product.generalEntities ?? []).flatMap((entity) => candidates({ ...product, entity }))];
      // No class takes it, and none names its entity but to let the rest go (`othersUnclassed`): the class that takes the
      // unclassed, as a box of its size. A product of another kind than the class that names its entity takes (a gable
      // roof, a half-turn stair) isn't one: it stays linked.
      const named = [product.entity, ...(product.generalEntities ?? [])].flatMap((entity) => byEntity.get(entity.toUpperCase()) ?? []);
      if (found.length === 0 && product.physical === true && named.every(({ hint }) => hint.othersUnclassed === true)) {
        const home = unclassed();
        if (home) return { ok: true, choice: home };
      }
      if (found.length === 0 && typeOf(product) === null) {
        // Say which class it would have been, had the file said what it is.
        const held = (byEntity.get(product.entity.toUpperCase()) ?? []).find(({ hint }) => hint.requiresPredefinedType && hint.predefinedType);
        if (held) return { ok: false, cls: null, reason: `it has no predefined type, and ${held.cls.label} takes only an ${held.hint.entity} marked ${held.hint.predefinedType?.toUpperCase()}` };
      }
      return first(found, () => true);
    },
    chooseGroup(group) {
      return first(candidates(group), (rule) => rule.convertGroup !== undefined);
    },
  };
}
