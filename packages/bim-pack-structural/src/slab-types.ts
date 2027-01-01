import { drawingCaps, constructionMaterialId, elementsOfKind, elevationText, layerSetOf, paperLengthText, readableSlab, slabTop, type BimElement, type Command, type ElementId, type FieldProvider, type ScheduleDefinitionV2, type Slab, type UnitSystem } from "@permitzip/bim-kernel";
import { METAL_DECK_CLASS } from "./catalog";
import { bareDeckNote, compositeDeckNote, wrapPlanNote } from "./plan-symbols";
import { elementTypeValue, type FieldResolverDef } from "@permitzip/bim-pack/runtime";

/**
 * Slab types: the one set of slab data the plan notes, the type key, the slab
 * type legend and the concrete quantities all read.
 *
 * A slab type is an element type for slabs (`create_element_type`, `forKinds:
 * ["slab"]`) whose thickness is its `size` and whose construction data are
 * its values below. Thickness and typical reinforcement belong to the TYPE.
 * The top-of-structural-concrete elevation belongs to each SLAB: it is read
 * from the slab's own level and placement, so two S1 slabs keep their own
 * elevations and nothing here duplicates a type per elevation.
 *
 * Reinforcement is whatever the engineer entered. Nothing is designed or
 * inferred from the thickness; a missing size or spacing leaves the
 * reinforcement out of every output rather than guessing it.
 *
 * A slab's own value of the same key (`set_element_values`) overrides its
 * type's, as every other type value does (`elementTypeValue`).
 */

export const SLAB_TYPE_KEYS = {
  mark: "struct.slab_mark",
  /** For a custom solid concrete product, declare its material ID. A later material override must still match. */
  concreteMaterialId: "struct.slab_concrete_material",
  rebarSize: "struct.slab_rebar_size",
  /** Bar spacing, millimetres. */
  rebarSpacingMm: "struct.slab_rebar_spacing",
  /** `EW` (each way), `NS` or `E-W` / `N-S` for bars in one direction. */
  rebarDirection: "struct.slab_rebar_direction",
  /** `top`, `bottom` or `both`. */
  rebarLayer: "struct.slab_rebar_layer",
  /** Construction notes of the type. Entered, they take the place of the full note's standard wording after the reinforcement. */
  notes: "struct.slab_notes",
  /** An added instruction on the type or the slab, printed after the model-linked note. */
  customNote: "struct.slab_custom_note",
  /** The sheet the general notes are on (`S0.00`), named in the full note. */
  reference: "struct.slab_reference",
  /** `yes` or `no`, for a slab the model can't tell is on grade. */
  onGrade: "struct.slab_on_grade",
  /** `yes` on a concrete slab that somebody says is cast on metal deck: one element for both. It stays a slab, and its note names the deck. */
  onDeck: "struct.slab_on_deck",
  /** How a plan tag names the slab: `note` (the full note, the default), `short` (thickness and reinforcement alone) or `mark` (type key and legend). On the type, or on one slab to override its type. */
  annotation: "struct.slab_annotation",
} as const;

export type SlabAnnotationStyle = "note" | "short" | "mark";
export const SLAB_ANNOTATION_STYLES: readonly SlabAnnotationStyle[] = ["note", "short", "mark"];
/** The full note is the default. */
export const DEFAULT_SLAB_ANNOTATION: SlabAnnotationStyle = "note";

type Elements = Readonly<Record<string, BimElement>>;

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const value = (els: Elements, el: BimElement, key: string): unknown => elementTypeValue(els, el, key);

/** One entered value of a slab or deck as text, its own or its type's; empty when nobody entered it. */
export function enteredText(els: Elements, el: BimElement, key: string): string {
  const v = value(els, el, key);
  return typeof v === "number" ? String(v) : (text(v) ?? "");
}

const printed = (entered: string | null): string | null => (entered === null ? null : drawingCaps(entered));

/** The slab's type mark (`S1`), or null when it has no type or its type names no mark. */
export function slabTypeMark(els: Elements, slab: BimElement): string | null {
  const mark = text(value(els, slab, SLAB_TYPE_KEYS.mark));
  return printed(mark);
}

/**
 * QTO measures the whole slab. Only describe that volume as concrete for a
 * known solid concrete material. A composite assembly needs a layer takeoff.
 * Do not infer material from a rendering pattern, reinforcement or thickness.
 */
export function concreteMaterial(els: Elements, slab: Slab): string | null {
  if (text(value(els, slab, "material.layer_set"))) return null;
  // Even an unregistered instance material must override a concrete type default.
  const id = text(constructionMaterialId(els, slab));
  return id === "architecture.concrete_slab" || id === "architecture.concrete" || id === text(value(els, slab, SLAB_TYPE_KEYS.concreteMaterialId)) ? id : null;
}

/** The thickness as drafted: `8"` or `200 mm`. */
export function slabThicknessText(slab: Slab, units: UnitSystem): string {
  return paperLengthText(slab.thickness, units);
}

/**
 * The engineer's reinforcement, in drafting words (`#5 @ 12" OC EW TOP & BOT`),
 * or null unless a bar size and a spacing were both entered. `joiner` is how
 * both layers are written ("&" in a legend, "AND" in a sentence); `at` is "@" or "AT".
 */
export function slabReinforcementText(els: Elements, slab: BimElement, units: UnitSystem, style: "legend" | "note"): string | null {
  const size = text(value(els, slab, SLAB_TYPE_KEYS.rebarSize));
  const spacing = num(value(els, slab, SLAB_TYPE_KEYS.rebarSpacingMm));
  if (size === null || spacing === null) return null;
  const direction = text(value(els, slab, SLAB_TYPE_KEYS.rebarDirection));
  const layer = text(value(els, slab, SLAB_TYPE_KEYS.rebarLayer))?.toLowerCase();
  const layerWords = layer === "top" ? "TOP" : layer === "bottom" ? "BOT" : layer === "both" ? (style === "legend" ? "TOP & BOT" : "TOP AND BOT") : null;
  return [`${size.toUpperCase()} ${style === "legend" ? "@" : "AT"} ${paperLengthText(spacing, units)} OC`, direction?.toUpperCase() ?? null, layerWords].filter((p) => p !== null).join(" ");
}

/** The type's construction notes, upper case, or null. */
export function slabTypeNotes(els: Elements, slab: BimElement): string | null {
  return text(value(els, slab, SLAB_TYPE_KEYS.notes))?.toUpperCase() ?? null;
}

/** A floor thinner than this with no material is sheathing or a topping, not a slab, mm. */
const THINNEST_SLAB_MM = 75;

/** Floors that hold no bars, whatever their type lists. */
const TIMBER = /wood|oak|timber|plywood|osb|clt/i;
/** Building materials that are a floor themselves, and no finish on a concrete one. */
const NO_FINISH = /wood|oak|timber|plywood|osb|clt|steel|metal|bronze|alumin|glass|gypsum/i;

const beamMarks = new WeakMap<object, ReadonlySet<string>>();
/** A slab with a beam's mark is that precast piece's flange (a double tee's, say), not a slab cast in place. */
function isPieceFlange(els: Elements, slab: Slab): boolean {
  const mark = text(value(els, slab, "mark"));
  if (!mark) return false;
  let marks = beamMarks.get(els);
  if (!marks) {
    marks = new Set(elementsOfKind(els, "beam").flatMap((b) => text(b.values?.mark) ?? []));
    beamMarks.set(els, marks);
  }
  return marks.has(mark);
}

/**
 * Whether a plan note calls the slab concrete: a known solid concrete material; bars the engineer entered, whatever the
 * finish on top; or a floor thick enough to be a slab with no material, or with only a finish named. Paving, planting,
 * timber and layered assemblies without bars are not. Quantities ask `concreteMaterial`, which takes only a stated material.
 */
function notedAsConcrete(els: Elements, slab: Slab): boolean {
  if (isPieceFlange(els, slab)) return false;
  if (concreteMaterial(els, slab) !== null || isSlabOnDeck(slab)) return true;
  if (slab.classId === "struct.roof_deck" || slab.classId === METAL_DECK_CLASS) return false;
  const material = text(constructionMaterialId(els, slab));
  if (text(value(els, slab, SLAB_TYPE_KEYS.rebarSize)) && !(material && TIMBER.test(material))) return true;
  if (slab.classId === "struct.floor_deck" || text(value(els, slab, "material.layer_set")) || slab.thickness < THINNEST_SLAB_MM) return false;
  return material === null || (material.startsWith("architecture.") && !NO_FINISH.test(material));
}

type Box = readonly [minX: number, minY: number, maxX: number, maxY: number];
const boxOf = (pts: readonly { readonly x: number; readonly y: number }[]): Box => [Math.min(...pts.map((p) => p.x)), Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.y))];
const overlaps = (a: Box, b: Box): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** A slab on a level this far below another's puts that one on an upper storey, mm. */
const STOREY_MM = 2400;

/** A slab bears on the ground when it says so, or when it is on the model's lowest storey with no slab under it and no beam holding it up. */
export function slabIsOnGrade(els: Elements, slab: Slab): boolean {
  const said = text(value(els, slab, SLAB_TYPE_KEYS.onGrade))?.toLowerCase();
  if (said === "yes" || said === "no") return said === "yes";
  if (isDeckClass(slab.classId) || isSlabOnDeck(slab)) return false;
  const p = slab.placement;
  const level = p?.kind === "area" ? els[p.levelId] : undefined;
  if (level?.kind !== "level") return true;
  const drawing = readableSlab(slab, "drawing");
  if (!drawing) return false;
  const own = boxOf(drawing.outline);
  for (const b of elementsOfKind(els, "beam")) if (b.placement?.kind === "line" && b.placement.levelId === level.id && overlaps(own, boxOf([b.start, b.end]))) return false;
  for (const s of elementsOfKind(els, "slab")) {
    const under = s.id !== slab.id && s.placement?.kind === "area" ? els[s.placement.levelId] : undefined;
    if (under?.kind !== "level" || under.elevationMm >= level.elevationMm) continue;
    if (under.elevationMm <= level.elevationMm - STOREY_MM) return false;
    const below = readableSlab(s, "drawing");
    if (below && overlaps(own, boxOf(below.outline))) return false;
  }
  return true;
}

/** A slab-specific instruction overrides its type's until the override is cleared. */
export function slabCustomNote(els: Elements, slab: BimElement): string | null {
  return printed(text(value(els, slab, SLAB_TYPE_KEYS.customNote)));
}

/**
 * `TOSC EL = 100'-0"` from the slab's own level and top face, or null for a
 * slab with no level, or a sloped one (its top is not one elevation, and none is invented).
 */
export function slabToscText(els: Elements, slab: Slab, units: UnitSystem): string | null {
  const p = slab.placement;
  if (p?.kind !== "area" || !notedAsConcrete(els, slab)) return null;
  if (p.slope && p.slope.rise !== 0) return null;
  const level = els[p.levelId];
  if (level?.kind !== "level") return null;
  return `TOSC EL = ${elevationText(level.elevationMm + slabTop(slab).topMm, units)}`;
}

/** A roof or floor deck that is bare steel: no concrete, no layered assembly, and no other material than steel or metal. */
export function isBareDeck(els: Elements, slab: Slab): boolean {
  if (!isDeckClass(slab.classId) || isSlabOnDeck(slab)) return false;
  if (concreteMaterial(els, slab) || text(value(els, slab, "material.layer_set"))) return false;
  const material = text(constructionMaterialId(els, slab));
  return material === null || /steel|metal/i.test(material);
}

type AreaSlab = Slab & { readonly placement: Extract<NonNullable<Slab["placement"]>, { kind: "area" }> };
const isAreaSlab = (slab: Slab): slab is AreaSlab => slab.placement?.kind === "area";

/** Whether a class is a structural deck: a metal deck, or a roof or floor deck. */
const isDeckClass = (classId: string | undefined): boolean => classId === METAL_DECK_CLASS || classId === "struct.roof_deck" || classId === "struct.floor_deck";

/** Whether somebody said this concrete slab is cast on metal deck. Read from the slab itself: a type can't say it for every slab. */
export const isSlabOnDeck = (el: BimElement | undefined): boolean => el?.kind === "slab" && text(el.values?.[SLAB_TYPE_KEYS.onDeck])?.toLowerCase() === "yes";

/** The structural deck a record is, or null: a deck, or a slab stated to be on one, placed as an area. */
export function deckOf(el: BimElement | undefined): AreaSlab | null {
  return el?.kind === "slab" && (isDeckClass(el.classId) || isSlabOnDeck(el)) && isAreaSlab(el) ? el : null;
}

/**
 * What somebody can say a slab is, so its deck can be noted: bare steel deck on a roof or a floor, or a concrete slab on
 * metal deck. The first two change its class. The last leaves it the slab it is.
 */
export const DECK_STATEMENTS = ["roof_deck", "floor_deck", "slab_on_deck"] as const;
export type DeckStatement = (typeof DECK_STATEMENTS)[number];

/** Why a slab reads as concrete, in words, or null: a stated material, a concrete layer, bars, or a thickness with no material. */
function readsAsConcrete(els: Elements, slab: Slab): string | null {
  const material = concreteMaterial(els, slab);
  if (material !== null) return `its material is ${material}`;
  if (layerSetOf(els, slab)?.layers.some((l) => /concrete/i.test(l.materialId))) return "its layers hold concrete";
  // Somebody already said a deck is one, so its depth alone doesn't make it concrete.
  if (isDeckClass(slab.classId) && !text(value(els, slab, SLAB_TYPE_KEYS.rebarSize)) && !isSlabOnDeck(slab)) return null;
  const { classId: _deck, ...plain } = slab;
  if (text(value(els, slab, "material.layer_set")) || !notedAsConcrete(els, plain as Slab)) return null;
  return text(value(els, slab, SLAB_TYPE_KEYS.rebarSize)) ? "it has reinforcing bars" : `it has no steel material and is ${slabThicknessText(slab, "imperial")} thick, so its plan note calls it a concrete slab`;
}

/**
 * The one command that says what a slab is, or why it can't be that. It is only ever built for a slab somebody named: no
 * slab becomes a deck because of its thickness, what is under it, or a value somebody typed on it. The slab keeps its id,
 * outline, thickness, material and values. Null when it is that already.
 */
export function deckStatement(els: Elements, el: BimElement | undefined, as: DeckStatement): { readonly command: Command | null } | { readonly refused: string } {
  if (el?.kind !== "slab") return { refused: el ? `is a ${el.kind.replace(/_/g, " ")}, not a slab` : "isn't in the model" };
  if (!isAreaSlab(el)) return { refused: "has no outline placed on a level, so it can't be given a span. Draw it as a floor first" };
  if (el.classId === METAL_DECK_CLASS) return { refused: "is already a metal deck of its own. Annotate it without saying what it is" };
  if (el.classId !== undefined && el.classId !== "arch.slab" && !isDeckClass(el.classId)) return { refused: `is a ${el.classId}, which is no floor, roof or deck` };
  const concrete = readsAsConcrete(els, el);
  if (as === "slab_on_deck") {
    if (isSlabOnDeck(el)) return { command: null };
    if (!concrete) return { refused: "holds no concrete the model knows of. Set its concrete material first, or say it is bare steel deck" };
    return { command: { type: "set_element_values", elementIds: [el.id], values: { [SLAB_TYPE_KEYS.onDeck]: "yes" } } };
  }
  const classId = `struct.${as}`;
  if (concrete) return { refused: `can't be bare steel deck: ${concrete}. For concrete on metal deck, say it is a slab on deck` };
  if (text(value(els, el, "material.layer_set"))) return { refused: "is a layered assembly, not bare steel deck" };
  const material = text(constructionMaterialId(els, el));
  if (material !== null && !/steel|metal/i.test(material)) return { refused: `can't be bare steel deck: its material is ${material}` };
  // Existing floor/roof deck classes can carry concrete. A matching class
  // makes the edit a no-op only after confirming the bare deck statement.
  if (el.classId === classId) return { command: null };
  return { command: { type: "set_element_class", elementIds: [el.id], classId } };
}

/** Why the deck note won't go on an element, and what to do: what a refusal and the panel both say. */
export function notDeckReason(els: Elements, el: BimElement | undefined): string {
  if (el?.kind !== "slab") return el ? `is a ${el.kind.replace(/_/g, " ")}, not a deck` : "isn't in the model";
  const concrete = readsAsConcrete(els, el);
  return concrete ? `is a concrete slab, not a structural deck (${concrete})` : `is not a structural deck: nothing says so, and its class is ${el.classId ?? "not set"}`;
}

/**
 * Turn a deck: its ribs run, and it spans, along `spanDeg` (0 left to right, 90 up the plan). The plan's circle and the
 * load path read this one value, so the symbol never says something the loads don't follow. Null when `el` is no deck.
 */
export function deckSpanCommand(el: BimElement | undefined, spanDeg: number): Command | null {
  const deck = deckOf(el);
  if (!deck) return null;
  const { placement } = deck;
  return { type: "set_element_placement", elementId: deck.id, placement: { ...placement, outline: [...placement.outline], ...(placement.holes ? { holes: placement.holes.map((h) => [...h]) } : {}), spanDirectionDeg: spanDeg } } as Command;
}

/** Whether anything that names the deck was entered: its profile, gauge, type or an instruction. */
const deckIsDescribed = (els: Elements, deck: BimElement): boolean => ["profile", "gauge", "type", "instructions"].some((k) => text(value(els, deck, `struct.deck_${k}`)) !== null);

/**
 * The bare steel deck note, as the plan symbol words it, from what the engineer entered. A metal or roof deck nobody has described
 * yet prints a blank where its profile and gauge go; a floor deck, which may be composite, prints nothing until it is.
 */
export function deckNoteText(els: Elements, deck: BimElement): string {
  const v = (k: string): string | undefined => text(value(els, deck, `struct.deck_${k}`)) ?? undefined;
  const described = deckIsDescribed(els, deck);
  if (!described && !(deck.kind === "slab" && (deck.classId === "struct.roof_deck" || deck.classId === METAL_DECK_CLASS))) return "";
  return bareDeckNote({ profile: described ? v("profile") : NOT_ENTERED, gauge: v("gauge"), deckType: v("type"), reference: v("reference"), instructions: v("instructions") });
}

/**
 * `CONC SLAB REINF WITH #4 AT 12" OC EW TOP ON 1.5B 22 GA MTL DECK REF GENERAL NOTES ON SHT S0.02 (TOTAL SLAB THICKNESS = 5")`.
 * One element stands for the slab and its deck, so its thickness is the total. What nobody entered prints as a blank.
 */
function slabOnDeckNote(els: Elements, slab: Slab, units: UnitSystem): string {
  const v = (k: string): string | undefined => text(value(els, slab, `struct.deck_${k}`)) ?? undefined;
  const named = v("profile") ?? v("type") ?? v("gauge");
  const reinf = slabReinforcementText(els, slab, units, "note") ?? NOT_ENTERED;
  const deck = compositeDeckNote({ profile: named ? v("profile") : NOT_ENTERED, gauge: v("gauge"), deckType: v("type"), reference: v("reference"), instructions: v("instructions"), total: slabThicknessText(slab, units) });
  return `CONC SLAB REINF WITH ${reinf} ${deck}`;
}

/** Where the engineer writes the bars or the deck profile, until entered: a note never leaves them out or makes them up. */
const NOT_ENTERED = "________";
const SUBGRADE = "THE GEOTECHNICAL REPORT FOR SUBGRADE PREPARATION AND SLAB CONSTRUCTION NOTES. (PROVIDE VAPOR RETARDER PER SPECS IMMEDIATELY BELOW THE SLAB)";

/**
 * The slab's plan note, or empty for a floor that is no concrete slab (timber, a layered assembly).
 *
 * - `note`: `8" CONC SLAB REINF WITH #5 AT 12" OC EW TOP AND BOT, ON PREPARED SUBGRADE. REF SHT S0.00, AND THE GEOTECHNICAL
 *   REPORT FOR SUBGRADE PREPARATION AND SLAB CONSTRUCTION NOTES. (PROVIDE VAPOR RETARDER PER SPECS IMMEDIATELY BELOW THE SLAB)`.
 *   The type's own notes replace the wording after the reinforcement. A slab off the ground says nothing of subgrade.
 * - `short`: `5" SLAB ON GRADE REINF WITH #4 AT 12" OC EA WAY TOP.`
 */
export function slabNoteText(els: Elements, slab: Slab, units: UnitSystem, style: "note" | "short" = "note"): string {
  if (isBareDeck(els, slab)) return deckNoteText(els, slab);
  if (!notedAsConcrete(els, slab)) return "";
  if (isSlabOnDeck(slab)) return slabOnDeckNote(els, slab, units);
  const grade = slabIsOnGrade(els, slab);
  const thick = slabThicknessText(slab, units);
  const reinf = slabReinforcementText(els, slab, units, "note") ?? NOT_ENTERED;
  if (style === "short") return `${thick} ${grade ? "SLAB ON GRADE" : "CONC SLAB"} REINF WITH ${reinf.replace(/\bEW\b/, "EA WAY")}.`;
  const head = `${thick} CONC SLAB REINF WITH ${reinf}`;
  const notes = slabTypeNotes(els, slab);
  if (notes) return `${head}, ${notes.replace(/\.$/, "")}.`;
  const sheet = text(value(els, slab, SLAB_TYPE_KEYS.reference))?.toUpperCase();
  if (grade) return `${head}, ON PREPARED SUBGRADE. REF ${sheet ? `SHT ${sheet}, AND ` : ""}${SUBGRADE}`;
  return `${head}.${sheet ? ` REF SHT ${sheet} FOR SLAB CONSTRUCTION NOTES.` : ""}`;
}

/** Cap height of a note's text, and how wide its lines run, in paper millimetres: a full note breaks where a hand-drafted one does. */
const NOTE_TEXT_MM = 2;
const NOTE_LINE_MM = { note: 59.4, short: 51, deck: 44.8 } as const;

/** A note as its box prints it, line by line. */
export function slabNoteLines(els: Elements, slab: Slab, note: string, style: SlabAnnotationStyle): string[] {
  return wrapPlanNote(note, 400, NOTE_TEXT_MM, isBareDeck(els, slab) || isSlabOnDeck(slab) ? NOTE_LINE_MM.deck : style === "short" ? NOTE_LINE_MM.short : NOTE_LINE_MM.note);
}

/** How this slab's plan tag reads: its own choice, else its type's, else the full note. */
export function slabAnnotationStyle(els: Elements, slab: BimElement): SlabAnnotationStyle {
  const v = text(value(els, slab, SLAB_TYPE_KEYS.annotation))?.toLowerCase();
  if (v === "short") return "short";
  return v === "mark" && slabTypeMark(els, slab) !== null ? "mark" : DEFAULT_SLAB_ANNOTATION;
}

/** The note this slab's style prints, or null when it prints its type key or has nothing to say. */
function tagNote(els: Elements, slab: Slab, units: UnitSystem): string | null {
  const style = slabAnnotationStyle(els, slab);
  return style === "mark" ? null : slabNoteLines(els, slab, slabNoteText(els, slab, units, style), style).join("\n") || null;
}

const isSlab = (el: BimElement): el is Slab => el.kind === "slab";
const NO_TYPE = "NO TYPE";

type Field = NonNullable<FieldProvider["fields"]>[number];
const READS = { elementKinds: ["level", "element_type", "beam", "slab"] } as const;
const locked = { kind: "none", reason: "Set the slab type's values (struct.slab_*) on its type, or on the slab to override." } as const;

const slabField = (path: string, label: string, read: (slab: Slab, els: Elements, units: UnitSystem) => string | null): Field => ({
  path,
  label,
  classes: ["arch.slab"],
  valueType: "text",
  writer: locked,
  group: "Slab type",
  deps: READS,
  read: (el, ctx) => (isSlab(el) ? read(el, ctx.elements, ctx.unitSystem ?? "imperial") : null),
});

/**
 * Slab-type fields, for schedules, the legend and tags. The `struct.slab_tag_*`
 * fields are what the one slab tag style prints: each is empty unless this
 * slab's annotation style asks for it, so a slab never shows a full note and
 * a type key together.
 */
export const SLAB_TYPE_FIELDS: readonly Field[] = [
  slabField("struct.slab_concrete_id", "Solid concrete material", (s, e) => concreteMaterial(e, s)),
  slabField("struct.slab_type", "Slab type", (s, e) => slabTypeMark(e, s)),
  slabField("struct.slab_type_label", "Slab type (or NO TYPE)", (s, e) => slabTypeMark(e, s) ?? NO_TYPE),
  slabField("struct.slab_thickness", "Slab thickness", (s, _e, u) => slabThicknessText(s, u)),
  slabField("struct.slab_reinforcement", "Slab reinforcement", (s, e, u) => slabReinforcementText(e, s, u, "legend")),
  slabField("struct.slab_type_notes", "Slab type notes", (s, e) => slabTypeNotes(e, s)),
  slabField("struct.slab_tosc", "Top of structural concrete", (s, e, u) => slabToscText(e, s, u)),
  slabField("struct.slab_note", "Slab full note", (s, e, u) => slabNoteText(e, s, u) || null),
  slabField("struct.slab_custom_note", "Slab added instruction", (s, e) => slabCustomNote(e, s)),
  slabField("struct.slab_tag_mark", "Slab tag: type key", (s, e) => (slabAnnotationStyle(e, s) === "mark" ? slabTypeMark(e, s) : null)),
  slabField("struct.slab_tag_tosc", "Slab tag: TOSC line", (s, e, u) => (slabAnnotationStyle(e, s) !== "mark" ? slabToscText(e, s, u) : null)),
  slabField("struct.slab_tag_note", "Slab tag: note", (s, e, u) => tagNote(e, s, u)),
  slabField("struct.slab_tag_custom", "Slab tag: added instruction", (s, e) => (slabAnnotationStyle(e, s) !== "mark" ? slabCustomNote(e, s) : null)),
];

/** The lines the slab tag style prints, in order; a line with no value drops out. */
export const SLAB_TAG_LINES: readonly string[] = ["{struct.slab_tag_mark}", "{struct.slab_tag_tosc}", "{struct.slab_tag_note}", "{struct.slab_tag_custom}"];

/** Who a slab schedule covers: all slabs, or those on named levels or in one group (a sheet's drawing). */
export interface SlabScheduleScope {
  readonly levels?: readonly string[];
  readonly groupId?: string;
}

const base = (name: string, scope: SlabScheduleScope): Pick<ScheduleDefinitionV2, "name" | "source" | "sort" | "groups" | "itemize" | "presentation" | "display"> => ({
  name,
  source: { kind: "classes", classes: ["arch.slab"], includeSubclasses: true, ...(scope.levels ? { scope: { levels: scope.levels } } : {}) },
  sort: [{ path: "struct.slab_type_label", direction: "asc" }],
  groups: [],
  itemize: false,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.3, emptyText: "NONE" },
});

/**
 * The slab type legend: one row per type on the sheet, whatever the number of
 * slabs. Mark, thickness, reinforcement and the type's notes; no elevation,
 * because slabs of one type do not share one. Slabs with no type are left out.
 */
export function slabLegendSchedule(scope: SlabScheduleScope = {}): ScheduleDefinitionV2 {
  return {
    ...base("SLAB TYPES", scope),
    columns: [
      { id: "mark", kind: "field", path: "struct.slab_type", heading: "MARK" },
      { id: "thickness", kind: "field", path: "struct.slab_thickness", heading: "THICKNESS" },
      { id: "reinforcement", kind: "field", path: "struct.slab_reinforcement", heading: "REINFORCEMENT" },
      { id: "notes", kind: "field", path: "struct.slab_type_notes", heading: "NOTES" },
    ],
    filters: [{ path: "struct.slab_type", op: "present" }, ...(scope.groupId ? [{ path: "group_id", op: "equals" as const, value: scope.groupId }] : [])],
    groups: [{ path: "struct.slab_type", header: false, footer: false, totals: false }],
    grandTotals: false,
  };
}

/**
 * The takeoff and the itemized edge detail share quantities and exclusions.
 * Group by the raw mark so an absent mark stays separate even if someone
 * names a type "NO TYPE". Total volume already includes turned-down edges.
 */
export function slabQuantitySchedule(scope: SlabScheduleScope & { readonly itemize?: boolean } = {}): ScheduleDefinitionV2 {
  const itemize = scope.itemize ?? false;
  const defaults = base(itemize ? "SLAB EDGE CONCRETE TAKEOFF" : "SLAB CONCRETE BY TYPE", scope);
  return {
    ...defaults,
    columns: [
      ...(itemize ? [{ id: "mark", kind: "field" as const, path: "mark", heading: "MARK" }] : []),
      { id: "slab_type", kind: "field", path: "struct.slab_type_label", heading: "SLAB TYPE" },
      { id: "thickness", kind: "field", path: "thickness", heading: "SLAB THICKNESS" },
      { id: "qto.area", kind: "field", path: "qto.area", heading: "AREA", total: true },
      { id: "qto.volume_edge_thickening", kind: "field", path: "qto.volume_edge_thickening", heading: "EDGE CONCRETE", total: true },
      { id: "qto.volume", kind: "field", path: "qto.volume", heading: "TOTAL CONCRETE", total: true },
    ],
    filters: [...(scope.groupId ? [{ path: "group_id", op: "equals" as const, value: scope.groupId }] : []), { path: "struct.slab_concrete_id", op: "present" }],
    sort: itemize ? [{ path: "mark", direction: "asc" }] : defaults.sort,
    groups: itemize ? [] : [{ path: "struct.slab_type", header: false, footer: false, totals: false }],
    grandTotals: true,
    itemize,
  };
}

const SLAB_FIELD_BY_PATH = new Map(SLAB_TYPE_FIELDS.map((f) => [f.path, f] as const));

/** Lets a tag style print the slab fields (`{struct.slab_tag_note}`); the same readers feed schedules. */
export const SLAB_TAG_FIELD_RESOLVER: FieldResolverDef = {
  id: "struct.slab",
  resolveRank: 4,
  listRank: 31,
  paths: SLAB_TYPE_FIELDS.map((f) => ({ path: f.path, label: f.label, on: "class" as const, classes: ["arch.slab"], example: f.path === "struct.slab_tag_mark" ? "S1" : "8\" CONC SLAB" })),
  resolve: (elements, elementId, path, opts) => {
    const f = SLAB_FIELD_BY_PATH.get(path);
    const el = elements[elementId];
    if (!f || !el || !isSlab(el) || !f.read) return null;
    const v = f.read(el, { elements, unitSystem: opts.unitSystem ?? "imperial" });
    return typeof v === "string" && v !== "" ? { value: v, text: v } : null;
  },
  reads: (elements, elementId) => {
    const el = elements[elementId];
    if (el?.kind !== "slab") return [];
    const ids: ElementId[] = [];
    if (el.typeId) ids.push(el.typeId);
    if (el.placement?.kind === "area") ids.push(el.placement.levelId);
    return ids;
  },
};
