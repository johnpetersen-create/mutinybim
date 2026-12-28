// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { anchorDemandSchema } from "../wood-anchorage/anchorage-calc";
import { jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";

/**
 * Wood connectors and hardware: what is stored.
 *
 * A connector set is a `component` of class `struct.wood_connectors`. It holds
 * a library of the products an engineer allows and the connections they are
 * chosen for. A product is a manufacturer's (maker, model, the report or
 * catalog and its revision) or the engineer's own generic one. Its rated
 * capacities, fasteners, member sizes and limits are what its source says, as
 * the engineer enters them: none is built in, and none is filled in when
 * missing. A connection names real framing member ends, posts or shear wall
 * chords, so its demand is read from the gravity transfer and the lateral
 * system, never typed twice.
 */

export const CONNECTOR_CLASS = "struct.wood_connectors";
export const CONNECTOR_CATEGORY = "wood_connectors";
/** Only in a guest's copy: where the hardware stands, and nothing about it. */
export const CONNECTORS_DRAWN_KEY = "struct.connectors_drawn";

export const CONNECTOR_APPLICATIONS = ["joist_hanger", "beam_to_post", "post_base", "post_cap", "hold_down", "strap", "tie", "roof_to_wall", "anchor", "fastener_assembly"] as const;
export type ConnectorApplication = (typeof CONNECTOR_APPLICATIONS)[number];
/**
 * The way the carried member is pushed on the connection: down onto it, up off
 * it, along the member it is fixed to, or across it.
 */
export const CONNECTOR_DIRECTIONS = ["down", "up", "along", "across"] as const;
export type ConnectorDirection = (typeof CONNECTOR_DIRECTIONS)[number];

const source = z.string().trim().min(3).max(160);
const short = z.string().trim().min(1).max(60);
const lb = z.number().finite().positive().max(1_000_000);
/** NDS 11.3.2: a connection takes no factor over 1.6. */
const duration = z.number().finite().min(0.9).max(1.6);
/** NDS Table N3, its footnote 1: a connection takes no factor over 1.0. */
const timeEffect = z.number().finite().min(0.6).max(1);
/** Specific gravity of wood, as NDS Table 12.3.3A gives it: 0.31 to 0.73. */
const gravity = z.number().finite().min(0.3).max(0.8);
const fastener = z.strictObject({ into: short, type: short, count: z.number().int().positive().max(400) });
export type ConnectorFastener = z.infer<typeof fastener>;
const range = z.tuple([z.number().finite().nonnegative().max(60), z.number().finite().positive().max(60)]);
const capacity = z.strictObject({
  direction: z.enum(CONNECTOR_DIRECTIONS), lb,
  /** The load duration factor the value is published at (NDS Table 2.3.2). Left out for an LRFD value. */
  duration: duration.optional(),
  /** The time effect factor an LRFD value is published at (NDS Table N3): 0.6 where it holds for every load. Left out for an ASD value. */
  timeEffect: timeEffect.optional(),
  /** The least specific gravity of wood the value is published for. Left out where the source doesn't tell species apart. */
  sg: gravity.optional(),
  /** Where this value differs from the product's own source. */
  source: source.optional(),
});
export const connectorProductSchema = z.strictObject({
  origin: z.enum(["manufacturer", "engineer"]),
  maker: short.optional(),
  model: short,
  /** The evaluation report, catalog or calculation the values are from, and which revision of it. */
  source,
  revision: short.optional(),
  use: z.array(z.enum(CONNECTOR_APPLICATIONS)).min(1).max(6),
  basis: z.enum(["asd", "lrfd"]),
  capacities: z.array(capacity).max(16),
  fasteners: z.array(fastener).max(8),
  /** Actual sizes it takes, inches. */
  fits: z.strictObject({ width: range.optional(), depth: range.optional(), onto: range.optional() }).optional(),
  limits: z.strictObject({ skewDeg: z.number().finite().min(0).max(90).optional(), slopeDeg: z.number().finite().min(0).max(90).optional(), service: z.array(short).max(6).optional() }).optional(),
  /** How loads in two directions at once are combined, where the source gives a rule. */
  interaction: z.strictObject({ rule: z.literal("linear"), source }).optional(),
  /** Conditions its source puts on the values that the model can't check, in the engineer's words. A connection says they are met. */
  restrictions: z.array(source).max(6).optional(),
  /** The page or table of its source. */
  page: short.optional(),
  /** Drawn size, inches: along the carried member, across it, and high. */
  drawn: z.tuple([z.number().finite().positive().max(60), z.number().finite().positive().max(60), z.number().finite().positive().max(120)]).optional(),
  /** The catalog record it was copied from (`adoptConnector`), and that record's digest then. */
  from: z.strictObject({ catalog: z.string().trim().min(1).max(200), model: short, digest: z.string().max(16) }).optional(),
});
export type ConnectorProduct = z.infer<typeof connectorProductSchema>;

const demand = z.strictObject({
  direction: z.enum(CONNECTOR_DIRECTIONS), lb, basis: z.enum(["asd", "lrfd"]), duration: duration.optional(), timeEffect: timeEffect.optional(), source,
  /** Demands with the same name act at once. */
  combination: short.optional(),
});
export type StatedDemand = z.infer<typeof demand>;
const ident = z.string().trim().min(1).max(200);
const at = z.union([
  z.strictObject({ framing: ident, members: z.array(z.string().trim().min(1).max(200)).min(1).max(120), end: z.enum(["a", "b", "both", "between", "top", "base"]) }),
  z.strictObject({ lateral: ident, chords: z.array(short).min(1).max(80) }),
  /** Every stud line a roof uplift set pulls on, into the top or out of the base of these walls; jambs are the sides of openings, field the rest. */
  z.strictObject({ uplift: ident, walls: z.array(ident).min(1).max(30), end: z.enum(["top", "base"]), where: z.enum(["jambs", "field"]).optional() }),
  /** Trusses on their walls, where a roof uplift set reads their supplier's uplift. */
  z.strictObject({ uplift: ident, trusses: z.union([z.literal("all"), z.array(ident).min(1).max(120)]) }),
]);
export type ConnectionPlace = z.infer<typeof at>;
const connection = z.strictObject({
  id: z.string().trim().min(1).max(40),
  product: short.optional(),
  at,
  service: short.optional(),
  /** What is specified on the drawings, where it is not the product's own schedule. */
  fasteners: z.array(fastener).max(8).optional(),
  /** Loads the model's path does not give, such as wind uplift at a rafter. */
  demands: z.array(demand).max(8).optional(),
  /** Where the connection ends on concrete: the anchorage's own stated capacity. It is not the connector's. */
  anchorage: z.strictObject({ basis: z.enum(["asd", "lrfd"]), up: lb.optional(), along: lb.optional(), source }).optional(),
  /** The specific gravity of the wood it is fastened to, the lighter of the two members. */
  sg: z.strictObject({ value: gravity, source }).optional(),
  /** Who or what says that product's restrictions are met here. It answers for no other product. */
  restrictionsMet: z.strictObject({ product: short, source }).optional(),
  /** What the product was chosen for (`connectorSetOf`'s digest). A change since makes the choice stale. */
  chosenFor: z.string().max(16).optional(),
});
export type ConnectorConnection = z.infer<typeof connection>;
const scope = z.strictObject({
  gravityTransfer: ident.optional(),
  lateralSystem: ident.optional(),
  roofUplift: ident.optional(),
  /** The load duration factor of each load, NDS Table 2.3.2: it depends on which live load it is, so it is stated. */
  duration: z.strictObject({ floor_live: duration, roof_live: duration, snow: duration, lateral: duration, source }).optional(),
});
export type ConnectorScope = z.infer<typeof scope>;

/** The wood member at a connection: `struct.wood_connected_member`'s input less the code, loads and capacity the model gives. The calc checks it. */
const memberSide = z.strictObject({
  connection: z.string().trim().min(1).max(40),
  direction: z.enum(CONNECTOR_DIRECTIONS),
  member: z.record(z.string(), z.unknown()),
  /** The loads, capacity and member it was checked for (`MemberSideRead.signature`). A change since makes it stale. */
  checkedFor: z.string().max(16).optional(),
});
export type MemberSideSetting = z.infer<typeof memberSide>;

/** The anchors under a connection or a sill: `struct.wood_anchorage`'s input less the code and the loads the model gives. */
const anchorageSetting = z.strictObject({
  id: z.string().trim().min(1).max(40),
  at: z.union([z.strictObject({ connection: z.string().trim().min(1).max(40) }), z.strictObject({ sill: z.array(short).min(1).max(40) })]),
  anchorage: z.record(z.string(), z.unknown()),
  /** The kind of the connection's own stated loads. A lateral system's cases say theirs. */
  kind: z.enum(["gravity", "wind", "seismic"]).optional(),
  /** Strength-level loads, where the model's are ASD. */
  demands: z.array(anchorDemandSchema).min(1).max(20).optional(),
  checkedFor: z.string().max(16).optional(),
});
export type AnchorageSetting = z.infer<typeof anchorageSetting>;

const LIBRARY: JsonField<Record<string, ConnectorProduct>> = {
  key: "struct.connector_library", max: 8000, label: "Connector library", property: "ConnectorLibrary", schema: z.record(short, connectorProductSchema),
  description: "JSON object of products, by the name connections use: { origin (manufacturer | engineer), maker?, model, source, revision?, use, basis (asd | lrfd), capacities: [{ direction (down | up | along | across), lb, duration? (ASD), timeEffect? (LRFD), source? }], fasteners: [{ into, type, count }], fits?, limits?, interaction?, drawn? }. Every value is typed from the product's own source; none is built in.",
};
const CONNECTIONS: JsonField<ConnectorConnection[]> = {
  key: "struct.connector_connections", max: 8000, label: "Connections", property: "Connections", schema: z.array(connection).max(60),
  description: "JSON list: { id, product?, at: { framing, members, end } or { lateral, chords } or { uplift, walls, end (top | base), where? (jambs | field) } or { uplift, trusses (all, or ids) }, service?, fasteners?, demands?, anchorage?, sg?, restrictionsMet?, chosenFor? }. The members are the framing sets' own keys (J5, G1), the chords a lateral system's (FA-W1-1:start).",
};
const SCOPE: JsonField<ConnectorScope> = {
  key: "struct.connector_scope", max: 800, label: "What it connects", property: "Scope", schema: scope,
  description: "JSON: { gravityTransfer?, lateralSystem?, roofUplift?, duration?: { floor_live, roof_live, snow, lateral, source } }. The gravity load transfer, the lateral system and the roof uplift its demands are read from, and the load duration factor of each load.",
};
const MEMBER_SIDES: JsonField<MemberSideSetting[]> = {
  key: "struct.connector_member_sides", max: 8000, label: "Wood member at each connection", property: "MemberSides", schema: z.array(memberSide).max(60),
  description: "JSON list: { connection, direction, member, checkedFor? }. The wood member's side of a connection, as struct.wood_connected_member takes it, without the code, the loads and the product's capacity: those are read from the model.",
};
const ANCHORAGES: JsonField<AnchorageSetting[]> = {
  key: "struct.connector_anchorages", max: 8000, label: "Anchors in concrete", property: "Anchorages", schema: z.array(anchorageSetting).max(40),
  description: "JSON list: { id, at: { connection } or { sill: [segments] }, anchorage, kind?, demands?, checkedFor? }. The anchors under a connection or a shear wall's sill, as struct.wood_anchorage takes them, without the code and the loads: those are read from the model.",
};

export const connectorParameters = (): PackParameterSet["parameters"] => jsonParameters([LIBRARY, CONNECTIONS, SCOPE, MEMBER_SIDES, ANCHORAGES], { classId: CONNECTOR_CLASS, group: "Wood connectors", pset: "MutinyBIM_WoodConnectors" });
export const isConnectorSet = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === CONNECTOR_CLASS;

export interface ConnectorSettings {
  readonly library: Readonly<Record<string, ConnectorProduct>>;
  readonly connections: readonly ConnectorConnection[];
  readonly scope: ConnectorScope;
  /** Left out when writing: the ones stored stay. */
  readonly memberSides?: readonly MemberSideSetting[];
  readonly anchorages?: readonly AnchorageSetting[];
}

export function readConnectorSettings(el: BimElement): { readonly settings: ConnectorSettings; readonly problems: readonly string[] } {
  const problems: string[] = [];
  const memberSides = readJson(el, MEMBER_SIDES, problems);
  const anchorages = readJson(el, ANCHORAGES, problems);
  return { settings: { library: readJson(el, LIBRARY, problems) ?? {}, connections: readJson(el, CONNECTIONS, problems) ?? [], scope: readJson(el, SCOPE, problems) ?? {}, ...(memberSides ? { memberSides } : {}), ...(anchorages ? { anchorages } : {}) }, problems };
}

/** What is wrong with a product's own values, in words that follow its name; null when nothing is. A set's library and a catalog hold products to the same rules. */
export function productProblem(p: Pick<ConnectorProduct, "basis" | "capacities">): string | null {
  const some = (f: (c: ConnectorProduct["capacities"][number]) => boolean) => p.capacities.some(f);
  if (p.basis === "asd" && some((c) => c.duration === undefined)) return "is ASD: state the load duration factor each capacity is published at";
  if (p.basis === "asd" && some((c) => c.timeEffect !== undefined)) return "is ASD: a time effect factor belongs to LRFD values";
  if (p.basis === "lrfd" && some((c) => c.duration !== undefined)) return "is LRFD: a load duration factor belongs to ASD values. State each capacity's timeEffect";
  if (p.basis === "lrfd" && some((c) => c.timeEffect === undefined)) return "is LRFD: state the time effect factor each capacity is published at (NDS Table N3), as timeEffect";
  const rows = p.capacities.map((c) => `${c.direction}|${c.duration ?? c.timeEffect ?? ""}|${c.sg ?? ""}`);
  return new Set(rows).size === rows.length ? null : "states two capacities for the same direction and load duration";
}

/** The values to store, checked, or why not. */
export function connectorSettingValues(s: ConnectorSettings): { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string } {
  const out: Record<string, string | null> = {};
  const refused = writeJson(LIBRARY, { ...s.library }, out) ?? writeJson(CONNECTIONS, [...s.connections], out) ?? writeJson(SCOPE, s.scope, out) ?? (s.memberSides ? writeJson(MEMBER_SIDES, [...s.memberSides], out) : null) ?? (s.anchorages ? writeJson(ANCHORAGES, [...s.anchorages], out) : null);
  if (refused) return { refused };
  for (const [name, p] of Object.entries(s.library)) {
    if (p.origin === "manufacturer" && (!p.maker || !p.revision)) return { refused: `product ${name} is a manufacturer's: state its maker and the revision or date of the source its values are from.` };
    const twice = productProblem(p);
    if (twice) return { refused: `product ${name} ${twice}.` };
  }
  const seen = new Set<string>();
  for (const c of s.connections) {
    if (seen.has(c.id)) return { refused: `two connections are ${c.id}: give each its own id.` };
    seen.add(c.id);
    if (c.product && !s.library[c.product]) return { refused: `connection ${c.id} uses ${c.product}, which is not in the library.` };
  }
  const sides = new Set<string>();
  for (const m of s.memberSides ?? []) {
    if (!seen.has(m.connection)) return { refused: `a wood member is stated for ${m.connection}, which is not a connection of this set.` };
    if (sides.has(`${m.connection}|${m.direction}`)) return { refused: `connection ${m.connection} states two wood members for its ${m.direction} load.` };
    sides.add(`${m.connection}|${m.direction}`);
  }
  const anchored = new Set<string>();
  for (const a of s.anchorages ?? []) {
    if (anchored.has(a.id)) return { refused: `two anchorages are ${a.id}: give each its own id.` };
    anchored.add(a.id);
    if ("connection" in a.at && !seen.has(a.at.connection)) return { refused: `anchorage ${a.id} is for ${a.at.connection}, which is not a connection of this set.` };
  }
  return { values: out };
}

/** The boxes a guest's copy draws, or null when `el` states a set of its own. */
export function readDrawnConnectors(el: BimElement): readonly (readonly number[])[] | null {
  const values = el.kind === "component" ? el.values : undefined;
  const raw = values?.[CONNECTORS_DRAWN_KEY];
  if (typeof raw !== "string" || values?.[CONNECTIONS.key] !== undefined) return null;
  try { return z.array(z.array(z.number().finite()).length(7)).safeParse(JSON.parse(raw)).data ?? []; } catch { return []; }
}
