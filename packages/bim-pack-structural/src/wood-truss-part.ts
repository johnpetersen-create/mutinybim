// SPDX-License-Identifier: Apache-2.0
import { clipConvexHalfPlane, type BimElement, type Command, type PartTypeDefinition, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import type { IfcRelationRow } from "@permitzip/bim-pack/runtime";
import { STRUCTURAL_MATERIAL } from "./materials";
import { CFS_TRUSS_CLASS, WOOD_TRUSS_CLASS, woodTrussDataSchema, woodTrussShape, type WoodTrussData, type WoodTrussMember, type WoodTrussShape } from "./wood-truss";

/**
 * A wood truss as a part type: one type per truss mark, one placed part per truss. Every reader already knows a part, so
 * plans, sections, 3D, schedules, tags, move, copy and undo work as they do for any other.
 *
 * - Each member of each ply and each plate is a solid of its own, so its edges show and IFC writes it as its own piece.
 * - What the shop drawing gives is kept whole in one type value (`WOOD_TRUSS_DATA_PARAM`), to read back and change.
 *   The figures a schedule or tag prints are type values of their own, with units.
 * - The part's point is the truss's x = 0, z = 0 on the middle of its thickness: with a level seat, the top of the plate
 *   at the left end. The truss runs along the part's x.
 */

export const WOOD_TRUSS_DATA_PARAM = "truss_data";
/** The same record for a steel truss, under a name of its own so a class can tell the two apart. */
export const CFS_TRUSS_DATA_PARAM = "steel_truss_data";
export const trussDataText = (definition: PartTypeDefinition): Value | undefined => definition.typeValues[WOOD_TRUSS_DATA_PARAM] ?? definition.typeValues[CFS_TRUSS_DATA_PARAM];
export const trussClassOf = (data: Pick<WoodTrussData, "material">): string => (data.material === "steel" ? CFS_TRUSS_CLASS : WOOD_TRUSS_CLASS);

type ParamDef = PartTypeDefinition["typeParams"][number];
type Value = PartTypeDefinition["typeValues"][string];

const round = (v: number, to = 1000) => Math.round(v * to) / to + 0;
const LBF = 4.4482216152605;
const PSF = 47.88025898033584;
const MPH = 0.44704;

const ROLE_WORDS: Readonly<Record<WoodTrussMember["role"], string>> = { top_chord: "Top chord", bottom_chord: "Bottom chord", web: "Web" };

/** What a schedule prints: a drawing entered point by point has no shape name. */
const configurationWords = (data: WoodTrussData) => (data.configuration === "explicit" ? "per drawing" : data.configuration.replace(/_/g, " "));

/** Each solid the truss is drawn with, in order: every ply's members, then the plates of each face. */
interface Piece {
  readonly kind: "member" | "plate";
  readonly name: string;
  readonly role?: WoodTrussMember["role"];
  readonly outline: readonly Vec2[];
  /** Across the truss, from its middle: front (toward −y) to back. */
  readonly y0: number;
  readonly y1: number;
  /** Which member of which ply it belongs to: a steel member is its web and two flanges. */
  readonly member?: string;
}

/**
 * A steel member as a C lying on its web: the web flat in the elevation at the front of its ply, and a flange along each
 * long edge reaching back from it. Lips are not drawn. Which way each really faces is the supplier's.
 */
function channel(outline: readonly Vec2[], steel: { readonly flangeMm: number; readonly thicknessMm: number }, front: number): Pick<Piece, "outline" | "y0" | "y1">[] {
  const long = outline.reduce<{ l: number; d: Vec2 }>((best, p, i) => {
    const q = outline[(i + 1) % outline.length] ?? p;
    const l = Math.hypot(q.x - p.x, q.y - p.y);
    return l > best.l ? { l, d: { x: (q.x - p.x) / l, y: (q.y - p.y) / l } } : best;
  }, { l: 0, d: { x: 1, y: 0 } });
  const n = { x: -long.d.y, y: long.d.x };
  const across = outline.map((p) => p.x * n.x + p.y * n.y);
  const [lo, hi] = [Math.min(...across), Math.max(...across)];
  const t = steel.thicknessMm;
  const edges = [(p: Vec2) => lo + t - (p.x * n.x + p.y * n.y), (p: Vec2) => p.x * n.x + p.y * n.y - (hi - t)].map((side) => clipConvexHalfPlane(outline, side));
  return [
    { outline, y0: front, y1: front + t },
    ...edges.filter((s) => s.length > 2).map((s) => ({ outline: s, y0: front + t, y1: front + steel.flangeMm })),
  ];
}

function trussPieces(data: WoodTrussData, shape: WoodTrussShape): Piece[] {
  const half = (data.plies * data.plyThicknessMm) / 2;
  const steelOf = new Map([...data.chords, ...data.webs].flatMap((m) => (m.steel ? [[m.id, m.steel] as const] : [])));
  const members = Array.from({ length: data.plies }, (_, ply) => shape.members.flatMap((m): Piece[] => {
    const front = -half + ply * data.plyThicknessMm;
    const own = { kind: "member" as const, member: `${ply}:${m.id}`, role: m.role, name: [data.mark, m.id, m.size, m.grade, data.plies > 1 ? `ply ${ply + 1}` : null].filter(Boolean).join(" ") };
    const steel = steelOf.get(m.id);
    return steel ? channel(m.outline, steel, front).map((p) => ({ ...own, ...p })) : [{ ...own, outline: m.outline, y0: front, y1: front + data.plyThicknessMm }];
  })).flat();
  const plates = shape.plates.flatMap((outline, i): Piece[] => {
    const p = data.plates[i];
    if (!p) return [];
    const name = [data.mark, "plate", p.at, p.type].filter(Boolean).join(" ");
    return [
      ...(p.face !== "back" ? [{ kind: "plate" as const, name: `${name} front`, outline, y0: -half - p.thicknessMm, y1: -half }] : []),
      ...(p.face !== "front" ? [{ kind: "plate" as const, name: `${name} back`, outline, y0: half, y1: half + p.thicknessMm }] : []),
    ];
  });
  return [...members, ...plates];
}

/** How many solids the truss is drawn with. A type with another count was redrawn by hand. */
export const trussSolidCount = (data: WoodTrussData, shape: WoodTrussShape): number => trussPieces(data, shape).length;

/** A type value and its definition, for each figure the drawing gives. */
function figures(data: WoodTrussData, shape: WoodTrussShape, units: UnitSystem): { readonly def: ParamDef; readonly value: Value }[] {
  const out: { def: ParamDef; value: Value }[] = [];
  const put = (name: string, label: string, def: Omit<ParamDef, "name" | "label">, value: Value | undefined) => {
    if (value !== undefined) out.push({ def: { name, label, ...def }, value });
  };
  const us = units === "imperial";
  const length = (name: string, label: string, mm: number | undefined) => put(name, label, { kind: "length", unit: "mm" }, mm === undefined ? undefined : round(mm));
  const count = (name: string, label: string, n: number | undefined) => put(name, label, { kind: "number", unit: "count" }, n);
  const words = (name: string, label: string, v: string | undefined) => put(name, label, { kind: "text", maxLength: 400 }, v);
  const force = (name: string, label: string, n: number | undefined) => put(name, label, { kind: "number", unit: us ? "lbf" : "N" }, n === undefined ? undefined : round(us ? n / LBF : n));
  const load = (name: string, label: string, pa: number | undefined) => put(name, label, { kind: "number", unit: us ? "psf" : "Pa" }, pa === undefined ? undefined : round(us ? pa / PSF : pa));
  // From the underside of the bottom chord to the peak, as a drawing gives it: an overhang's tail can hang lower.
  const heights = (role?: WoodTrussMember["role"]) => shape.members.filter((m) => role === undefined || m.role === role).flatMap((m) => m.outline.map((p) => p.y));
  const xs = shape.members.flatMap((m) => m.outline.map((p) => p.x));

  words("truss_configuration", "Truss configuration", configurationWords(data));
  length("truss_span", "Truss span", data.spanMm);
  words("truss_pitch", "Truss pitch", data.pitch);
  put("truss_slope", "Truss slope (rise over run)", { kind: "number", unit: us ? "ft/ft" : "m/m" }, data.slope === undefined ? undefined : round(data.slope, 1e6));
  length("truss_heel", "Heel height", data.heelMm);
  length("truss_height", "Overall height", Math.max(...heights()) - Math.min(...heights("bottom_chord")));
  length("truss_length", "Overall length", Math.max(...xs) - Math.min(...xs));
  put("truss_plies", "Plies", { kind: "number" }, data.plies);
  length("truss_spacing", "Truss spacing", data.spacingMm);
  count("truss_quantity", "Supplier quantity", data.quantity);
  data.bearings.forEach((b, i) => {
    const n = i + 1;
    length(`truss_bearing_${n}_width`, `Bearing ${n} width`, b.widthMm);
    force(`truss_reaction_${n}`, `Bearing ${n} reaction`, b.downN);
    force(`truss_uplift_${n}`, `Bearing ${n} uplift`, b.upliftN);
    force(`truss_horizontal_${n}`, `Bearing ${n} horizontal reaction`, b.horizontalN);
  });
  const l = data.designLoads;
  load("truss_top_live", "Top chord live load", l?.topLivePa);
  load("truss_top_snow", "Top chord snow load", l?.topSnowPa);
  load("truss_top_dead", "Top chord dead load", l?.topDeadPa);
  load("truss_bottom_live", "Bottom chord live load", l?.bottomLivePa);
  load("truss_bottom_dead", "Bottom chord dead load", l?.bottomDeadPa);
  if (l?.windMps !== undefined) put("truss_wind", "Design wind speed", { kind: "number", unit: us ? "mph" : "m/s" }, round(us ? l.windMps / MPH : l.windMps));
  words("truss_load_notes", "Design load notes", l?.notes);
  words("truss_supplier", "Truss supplier", data.supplier?.name);
  words("truss_job", "Supplier job number", data.supplier?.job);
  words("truss_drawing", "Supplier drawing", data.supplier?.drawing);
  words("truss_source", "Source of reactions and loads", data.source);
  return out;
}

/** What plans draw: a line along the truss with a tick at each bearing; at fine detail, each ply's outline. */
function planSymbol(data: WoodTrussData, shape: WoodTrussShape): PartTypeDefinition["symbol"] {
  const xs = shape.members.flatMap((m) => m.outline.map((p) => p.x));
  const [x0, x1] = [round(Math.min(...xs)), round(Math.max(...xs))];
  const tick = Math.max(75, data.plies * data.plyThicknessMm);
  const line = (from: [number, number], to: [number, number], pen: "thin" | "medium") => ({ kind: "line" as const, from, to, pen, detailLevels: ["coarse" as const, "medium" as const] });
  return [
    line([x0, 0], [x1, 0], "medium"),
    ...data.bearings.map((b) => { const x = round(b.fromMm + b.widthMm / 2); return line([x, -tick], [x, tick], "thin"); }),
    ...Array.from({ length: data.plies }, (_, i) => ({
      kind: "rect" as const, pen: "thin" as const, detailLevels: ["fine" as const],
      center: [round((x0 + x1) / 2), round((i + 0.5 - data.plies / 2) * data.plyThicknessMm)] as [number, number],
      size: [round(x1 - x0), round(data.plyThicknessMm)] as [number, number],
    })),
  ];
}

export type WoodTrussType =
  | { readonly ok: true; readonly definition: PartTypeDefinition; readonly shape: WoodTrussShape }
  | { readonly ok: false; readonly problems: readonly string[] };

/** The part type a truss is placed as, or what is wrong with its data in plain words. */
export function woodTrussPartType(input: unknown, units: UnitSystem = "imperial"): WoodTrussType {
  const read = woodTrussDataSchema.safeParse(input);
  if (!read.success) return { ok: false, problems: read.error.issues.slice(0, 5).map((i) => `${i.path.map(String).join(".") || "truss"}: ${i.message}.`) };
  const data = read.data;
  const shape = woodTrussShape(data, units);
  if (!shape.ok) return shape;
  const steel = data.material === "steel";
  const bare = [...data.chords, ...data.webs].find((m) => (m.steel !== undefined) !== steel);
  if (bare) return { ok: false, problems: [steel ? `${bare.id} has no steel section. Every member of a steel truss needs one.` : `${bare.id} is a steel section in a wood truss.`] };
  const rows = figures(data, shape, units);
  const param = steel ? CFS_TRUSS_DATA_PARAM : WOOD_TRUSS_DATA_PARAM;
  return {
    ok: true,
    shape,
    definition: {
      familyName: steel ? "Steel truss" : "Wood truss",
      typeName: data.mark,
      typeMark: data.mark,
      category: "generic",
      hosting: "free",
      description: steel ? `Prefabricated cold-formed steel truss: ${configurationWords(data)}.` : `Prefabricated wood truss with metal connector plates: ${configurationWords(data)}.`,
      typeParams: [...rows.map((r) => r.def), { name: param, label: "Truss data", kind: "text", maxLength: 65_536 }],
      typeValues: { ...Object.fromEntries(rows.map((r) => [r.def.name, r.value])), [param]: JSON.stringify(data) },
      instanceParams: [],
      connectors: [],
      // Pushed toward the front (−y), so an outline's own x is along the span and its y is up.
      geometry: trussPieces(data, shape).map((p) => ({
        kind: "oriented_extrusion" as const, axis: [0, -1, 0] as [number, number, number], z: round(-p.y1), height: round(p.y1 - p.y0),
        profile: p.outline.map((q): [number, number] => [round(q.x), round(q.y)]),
        material: p.kind === "plate" ? STRUCTURAL_MATERIAL.connectorPlate : steel ? STRUCTURAL_MATERIAL.galvanizedDeck : STRUCTURAL_MATERIAL.framingLumber,
      })),
      symbol: planSymbol(data, shape),
      tagFields: ["type_mark"],
      source: { kind: "script" },
    },
  };
}

/** A truss part type read back: its data, and the values someone has since changed by hand so they no longer match it. */
export type WoodTrussRead =
  | { readonly ok: true; readonly data: WoodTrussData; readonly shape: WoodTrussShape; readonly changedByHand: readonly string[] }
  | { readonly ok: false; readonly problem: string };

const reads = new WeakMap<PartTypeDefinition, WoodTrussRead>();

export function readWoodTruss(definition: PartTypeDefinition): WoodTrussRead {
  const known = reads.get(definition);
  if (known) return known;
  const result = readDefinition(definition);
  reads.set(definition, result);
  return result;
}

function readDefinition(definition: PartTypeDefinition): WoodTrussRead {
  const text = trussDataText(definition);
  if (typeof text !== "string") return { ok: false, problem: `${definition.typeName} isn't a wood truss: it has no truss data. Make one with building.woodTruss, or building.steelTruss in steel.` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, problem: `${definition.typeName}'s truss data can't be read: it isn't complete JSON. Make the truss again from its shop drawing.` };
  }
  const read = woodTrussDataSchema.safeParse(raw);
  if (!read.success) return { ok: false, problem: `${definition.typeName}'s truss data can't be read (${read.error.issues[0]?.path.map(String).join(".") ?? ""}: ${read.error.issues[0]?.message ?? "wrong shape"}). Make the truss again from its shop drawing.` };
  const shape = woodTrussShape(read.data);
  if (!shape.ok) return { ok: false, problem: `${definition.typeName}'s truss data doesn't make a truss: ${shape.problems[0] ?? ""}` };
  // Compare in the units the type was saved in.
  const units: UnitSystem = definition.typeParams.some((p) => p.unit === "lbf" || p.unit === "psf" || p.unit === "mph") ? "imperial" : "metric";
  const changedByHand = figures(read.data, shape, units).filter((f) => definition.typeValues[f.def.name] !== f.value).map((f) => f.def.label);
  return { ok: true, data: read.data, shape, changedByHand };
}

export interface WoodTrussRunInput {
  readonly typeId: string;
  /** Ids of the placed trusses, first to last. */
  readonly ids: readonly string[];
  readonly levelId: string;
  /** The first truss's left end, on the middle of its thickness. */
  readonly at: Vec2;
  /** The way the span runs, degrees counter-clockwise from +x. */
  readonly spanDeg: number;
  readonly spacingMm: number;
  /** Which side of the first truss the rest stand on, looking along the span. */
  readonly toward: "left" | "right";
  /** The seat's height over the level. */
  readonly heightMm: number;
  /** Default the wood truss's. */
  readonly classId?: string;
}

/** The commands that place a run of one truss type, square to its span at one spacing. */
export function planWoodTrussRun(run: WoodTrussRunInput): Command[] {
  const a = ((run.spanDeg + (run.toward === "left" ? 90 : -90)) * Math.PI) / 180;
  const at = (i: number): Vec2 => ({ x: round(run.at.x + Math.cos(a) * run.spacingMm * i, 10), y: round(run.at.y + Math.sin(a) * run.spacingMm * i, 10) });
  const placed = run.ids.map((partId, i): Command => ({
    type: "place_part", partId, typeId: run.typeId, levelId: run.levelId, position: at(i), rotationDeg: run.spanDeg, offsetMm: run.heightMm,
  }));
  const classed: Command[] = [];
  for (let i = 0; i < run.ids.length; i += 500) classed.push({ type: "set_element_class", elementIds: run.ids.slice(i, i + 500), classId: run.classId ?? WOOD_TRUSS_CLASS });
  return [...placed, ...classed];
}

/** A truss in IFC: an assembly (its class) of its chords, webs and plates, each with its own body. */
export const WOOD_TRUSS_IFC_RELATIONS: IfcRelationRow = {
  id: "struct.wood_truss_members",
  label: "Wood truss members",
  kinds: ["part"],
  relations(el: BimElement, elements) {
    const none = { objects: [], relations: [] };
    const type = el.kind === "part" ? elements[el.typeId] : undefined;
    if (type?.kind !== "part_type" || trussDataText(type.definition) === undefined) return none;
    const read = readWoodTruss(type.definition);
    if (!read.ok) return none;
    const pieces = trussPieces(read.data, read.shape);
    // Someone has since redrawn the type's solids: they are the truss, and nothing says which is which.
    if (pieces.length !== type.definition.geometry.length) return none;
    // A steel member is one object of three solids.
    const wholes = pieces.flatMap((p, i) => (p.member !== undefined && pieces[i - 1]?.member === p.member ? [] : [{ p, i }]));
    const objects = wholes.map(({ p, i }) => ({
      key: `truss-piece:${el.id}:${i + 1}`,
      name: p.role ? `${p.name} (${ROLE_WORDS[p.role].toLowerCase()})` : p.name,
      ...(p.kind === "plate" ? { entity: "IfcPlate", predefinedType: "GUSSET_PLATE" } : { entity: "IfcMember", predefinedType: p.role === "web" ? "MEMBER" : "CHORD" }),
      ownerSolids: p.member === undefined ? [i] : pieces.flatMap((q, j) => (q.member === p.member ? [j] : [])),
    }));
    return { objects, relations: [{ entity: "IfcRelAggregates", relating: el.id, related: objects.map((o) => ({ synthetic: o.key })) }] };
  },
};
