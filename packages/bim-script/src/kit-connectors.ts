// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  type AnchorageRead, type AnchorageSetting, type AnchorageSpec,
  CONNECTOR_CATEGORY, CONNECTOR_CLASS, connectorOptions, connectorPoints, connectorSetOf, connectorSets, connectorSettingValues, highestLevelOf, isConnectorSet, isGravityTransfer, isLateralSystem, isRoofUplift, memberSideOf, readConnectorSettings, readTransferSettings,
  type ConnectedMemberSpec, type ConnectorConnection, type ConnectorDirection, type ConnectorOption, type ConnectorProduct, type ConnectorScope, type MemberSideRead, type PlacedPoint,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.connectors / connectorsOf / connectorPoints / connectorOptions /
 * chooseConnector: wood connectors and hardware.
 *
 * A set holds a library of products as the engineer states them (a
 * manufacturer's, with its report and revision, or a generic one of the
 * engineer's own) and the connections they are for: joist and header ends,
 * post tops and bases, shear wall chords, stud lines that lift. Demands are
 * read from the gravity load transfer, the lateral system and the roof uplift. No rating is built in, and no product
 * is chosen, swapped or changed except by chooseConnector.
 */

export interface ConnectorSetSpec {
  /** The gravity transfer whose reactions, the lateral system whose hold-down forces, and the roof uplift whose net forces, are the demands; and each load's duration factor. */
  readonly scope: ConnectorScope;
  readonly library: Readonly<Record<string, ConnectorProduct>>;
  readonly connections: readonly ConnectorConnection[];
  /** Change this set; leave out to create one. */
  readonly id?: string;
}

export interface ConnectorPointInfo {
  /** The framing set, lateral system or roof uplift, and the member's key or chord, as a connection's `at` takes them. */
  readonly in: string;
  readonly key: string;
  readonly end: string;
  readonly kind: PlacedPoint["kind"];
  readonly hung: boolean;
  readonly to: string;
  readonly widthIn: number | null;
  readonly depthIn: number | null;
  readonly skewDeg: number | null;
  readonly slopeDeg: number | null;
  readonly demands: readonly { readonly name: string; readonly direction: string; readonly lb: number; readonly basis: "asd" | "lrfd"; readonly duration: number | null; readonly timeEffect: number | null; readonly source: string }[];
  readonly noDemand: string | null;
}

export interface ConnectionMemberInfo {
  readonly connection: string;
  readonly direction: string;
  readonly status: "passes" | "fails" | "incomplete";
  /** Whether it is still what it was recorded for. */
  readonly state: "unrecorded" | "current" | "stale";
  /** Demand over capacity of each side; null where a side is not fully checked. */
  readonly memberRatio: number | null;
  readonly memberCapacityLb: number | null;
  readonly fastenerRatio: number | null;
  readonly fastenerCapacityLb: number | null;
  readonly governs: "member" | "fastener" | null;
  readonly checks: readonly { readonly label: string; readonly ratio: number | null; readonly words: string }[];
  readonly open: readonly string[];
}

export interface ConnectorAnchorageInfo {
  readonly id: string;
  /** The connection, or the shear wall segments whose sill it is. */
  readonly connection: string | null;
  readonly segments: readonly string[];
  readonly status: "passes" | "fails" | "incomplete";
  readonly state: "unrecorded" | "current" | "stale";
  readonly governing: string | null;
  readonly worst: number | null;
  readonly checks: readonly { readonly label: string; readonly ratio: number | null; readonly words: string }[];
  /** The modes that apply and are not checked, or what is missing. */
  readonly open: readonly string[];
}
export interface ConnectorAnchorageSpec {
  readonly id: string;
  readonly at: { readonly connection: string } | { readonly sill: readonly string[] };
  /** Null takes it off. */
  readonly anchorage: AnchorageSpec | null;
  readonly kind?: "gravity" | "wind" | "seismic";
  /** Strength-level loads, where the model's are ASD. */
  readonly demands?: readonly { readonly name: string; readonly kind: "gravity" | "wind" | "seismic"; readonly tension_lb?: number; readonly along_lb?: number; readonly across_lb?: number; readonly source: string }[];
}

export interface ConnectorSetInfo {
  readonly id: string;
  readonly complete: boolean;
  readonly connections: readonly {
    readonly id: string; readonly product: string | null; readonly model: string | null; readonly places: readonly string[];
    readonly status: "ok" | "over" | "incomplete" | "not_chosen"; readonly choice: "none" | "unrecorded" | "current" | "stale"; readonly worst: number | null;
    readonly checks: readonly { readonly at: string; readonly load: string; readonly direction: string; readonly demandLb: number; readonly capacityLb: number | null; readonly ratio: number | null; readonly status: string; readonly how: string }[];
    /** The wood member's side, for each direction of load it is stated for. */
    readonly memberSides: readonly ConnectionMemberInfo[];
    /** The worse of the product and the wood member. Never ok unless both were checked for every load. */
    readonly overall: "ok" | "over" | "incomplete" | "not_chosen";
  }[];
  /** The anchors worked out under its connections and its shear walls' sills. */
  readonly anchorages: readonly ConnectorAnchorageInfo[];
  readonly unconnected: readonly string[];
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly ids: readonly string[] }[];
}

const SPEC = knownOptionKeys<ConnectorSetSpec>({ scope: true, library: true, connections: true, id: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const round = (v: number | null, d = 100) => (v === null ? null : Math.round(v * d) / d);

function setElement(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  return el && isConnectorSet(el) ? el : fail(call, `there is no wood connector set ${id}. Read components in the script's reads.`);
}

/** A set's values fill more fields than one edit takes, so only the changed ones are sent, a part at a time. */
function store(ctx: ScriptContext, el: BimElement, values: Readonly<Record<string, string | null>>): void {
  const now = el.kind === "component" ? el.values ?? {} : {};
  const changed = Object.entries(values).filter(([k, v]) => (now[k] ?? null) !== v);
  for (let i = 0; i < changed.length; i += 60) ctx.edit({ type: "set_element_values", elementIds: [el.id], values: Object.fromEntries(changed.slice(i, i + 60)) });
}

function pointInfo(p: PlacedPoint): ConnectorPointInfo {
  const [set = "", key = "", end = ""] = p.kind === "chord" ? [p.id.slice(0, p.id.indexOf("/")), p.label, p.label.split(":")[1] ?? ""] : p.id.split("/");
  return {
    in: set, key, end, kind: p.kind, hung: p.hung, to: p.to.kind === "missing" ? `nothing (${p.to.id})` : `${p.to.kind} ${p.to.id}`,
    widthIn: round(p.widthIn), depthIn: round(p.depthIn), skewDeg: round(p.skewDeg, 10), slopeDeg: round(p.slopeDeg, 10),
    demands: p.demands.map((d) => ({ name: d.name, direction: d.direction, lb: Math.round(d.lb), basis: d.basis, duration: d.duration, timeEffect: d.timeEffect ?? null, source: d.source })), noDemand: p.noDemand,
  };
}

const memberInfo = (m: MemberSideRead): ConnectionMemberInfo => ({
  connection: m.connection, direction: m.direction, status: m.status, state: m.state,
  memberRatio: round(m.result?.member?.utilisation ?? null, 1000), memberCapacityLb: round(m.result?.member?.capacityLb ?? null, 1),
  fastenerRatio: round(m.result?.fastener?.utilisation ?? null, 1000), fastenerCapacityLb: round(m.result?.fastener?.capacityLb ?? null, 1),
  governs: m.result?.governs ?? null, checks: (m.result?.checks ?? []).map((k) => ({ label: k.label, ratio: round(k.utilisation, 1000), words: k.words })), open: m.open,
});

const anchorageInfo = (a: AnchorageRead): ConnectorAnchorageInfo => ({
  id: a.id, connection: a.connection, segments: a.segments, status: a.status, state: a.state, governing: a.result?.worst?.label ?? null, worst: round(a.result?.worst?.utilisation ?? null, 1000),
  checks: (a.result?.checks ?? []).map((k) => ({ label: k.label, ratio: round(k.utilisation, 1000), words: k.words })), open: a.open,
});

function info(ctx: ScriptContext, el: BimElement): ConnectorSetInfo {
  const r = connectorSetOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail("structural.connectorsOf", `${el.id} is not a wood connector set.`);
  return {
    id: r.id, complete: r.complete, anchorages: r.anchorages.map(anchorageInfo), unconnected: r.unconnected, findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })),
    connections: r.connections.map((c) => ({
      id: c.id, product: c.productId, model: c.product?.model ?? null, places: c.points.map((p) => p.id), status: c.status, choice: c.choice, worst: round(c.worst),
      checks: c.checks.map((k) => ({ at: k.point, load: k.demand.name, direction: k.demand.direction, demandLb: Math.round(k.demand.lb), capacityLb: k.capacity, ratio: round(k.ratio), status: k.status, how: k.how })),
      memberSides: c.memberSides.map(memberInfo), overall: c.overall,
    })),
  };
}

export const connectors = {
  /** State a set of wood connectors: its library, its connections and what their demands are read from. With the id of a set, rewrites it. Returns its id. */
  connectors(ctx: ScriptContext, spec: ConnectorSetSpec): string {
    const call = "structural.connectors";
    assertKnownOptions(spec, SPEC, call);
    const elements = elementsOf(ctx);
    const gt = spec.scope?.gravityTransfer;
    const lat = spec.scope?.lateralSystem;
    const up = spec.scope?.roofUplift;
    if (!gt && !lat && !up) fail(call, "scope names a gravityTransfer, a lateralSystem, a roofUplift or some of them: the demands are read from them.");
    const gtEl = gt ? elements[gt] : undefined;
    const latEl = lat ? elements[lat] : undefined;
    const upEl = up ? elements[up] : undefined;
    if (up && !(upEl && isRoofUplift(upEl))) fail(call, `${up} is not a roof uplift set (structural.roofUplift).`);
    if (gt && !(gtEl && isGravityTransfer(gtEl))) fail(call, `${gt} is not a gravity transfer set (structural.gravityTransfer).`);
    if (lat && !(latEl && isLateralSystem(latEl))) fail(call, `${lat} is not a lateral system (structural.lateralSystem).`);
    const encoded = connectorSettingValues({ library: spec.library ?? {}, connections: spec.connections ?? [], scope: spec.scope });
    if ("refused" in encoded) return fail(call, encoded.refused);
    const had = spec.id === undefined ? undefined : elements[spec.id];
    if (had) {
      if (!isConnectorSet(had)) fail(call, `${had.id} is a ${had.kind}, not a wood connector set.`);
      store(ctx, had, encoded.values);
      return had.id;
    }
    const by = gtEl ?? latEl ?? upEl;
    if (by?.kind !== "component" || by.placement?.kind !== "point") return fail(call, `${gt ?? lat ?? up} has no place on a level.`);
    const id = spec.id ?? ctx.id("wood-connectors");
    ctx.edit({
      type: "create_element", elementId: id, levelId: highestLevelOf(elements, gtEl ? readTransferSettings(gtEl).settings.framing : []) ?? by.placement.levelId, kind: "component", category: CONNECTOR_CATEGORY, classId: CONNECTOR_CLASS,
      placement: { kind: "point", position: { x: by.placement.position.x - 600, y: by.placement.position.y }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 },
      values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },

  /** Read a set: each connection's places, checks, status and whether its product is still what it was chosen for; hung ends and lifting chords with nothing on them; findings. */
  connectorsOf(ctx: ScriptContext, id: string): ConnectorSetInfo {
    return info(ctx, setElement(ctx, "structural.connectorsOf", id));
  },

  /** Every wood connector set in the model. */
  connectorSets(ctx: ScriptContext): ConnectorSetInfo[] {
    return connectorSets(elementsOf(ctx)).map((el) => info(ctx, el));
  },

  /** Where connectors can go: every member end, post top and base, shear wall chord and lifting stud line or truss of a set's transfer, lateral system and roof uplift, with its size, what it lands on and the load there. */
  connectorPoints(ctx: ScriptContext, id: string, only?: { readonly kind?: PlacedPoint["kind"]; readonly hung?: boolean }): ConnectorPointInfo[] {
    const call = "structural.connectorPoints";
    if (only) assertKnownOptions(only, knownOptionKeys<NonNullable<typeof only>>({ kind: true, hung: true }), call);
    return connectorPoints(elementsOf(ctx), setElement(ctx, call, id), unitsOf(ctx)).filter((p) => (only?.kind === undefined || p.kind === only.kind) && (only?.hung === undefined || p.hung === only.hung)).map(pointInfo);
  },

  /** Try every product of the library on a connection: those that pass every check first, with why the others don't. It chooses none. */
  connectorOptions(ctx: ScriptContext, id: string, connection: string): ConnectorOption[] {
    const call = "structural.connectorOptions";
    return connectorOptions(elementsOf(ctx), setElement(ctx, call, id), connection, unitsOf(ctx)) ?? fail(call, `${id} has no connection ${connection}.`);
  },

  /**
   * Choose a product for a connection, and record what it was chosen for: a later change to its loads, members or the
   * product's values then reads as stale. A product that fails a check is refused, unless `despite` says why it is
   * chosen anyway; its findings stay. restrictionsMet says who or what confirms the product's own restrictions here.
   */
  chooseConnector(ctx: ScriptContext, id: string, choice: { readonly connection: string; readonly product: string; readonly despite?: string; readonly restrictionsMet?: string }): void {
    const call = "structural.chooseConnector";
    assertKnownOptions(choice, knownOptionKeys<typeof choice>({ connection: true, product: true, despite: true, restrictionsMet: true }), call);
    const el = setElement(ctx, call, id);
    const { settings, problems } = readConnectorSettings(el);
    if (problems.length) fail(call, `${id} can't be read: ${problems.join("; ")}.`);
    const write = (over: Partial<ConnectorConnection>) => {
      const r = connectorSettingValues({ ...settings, connections: settings.connections.map((c) => (c.id === choice.connection ? { ...c, ...over } : c)) });
      return "refused" in r ? fail(call, r.refused) : r.values;
    };
    const met = choice.restrictionsMet === undefined ? {} : { restrictionsMet: { product: choice.product, source: choice.restrictionsMet } };
    // Tried with what is said of its restrictions now, not with what was said before.
    const said = choice.restrictionsMet === undefined || el.kind !== "component" ? el : { ...el, values: { ...el.values, ...write(met) } } as BimElement;
    const elements = said === el ? elementsOf(ctx) : { ...elementsOf(ctx), [el.id]: said };
    const option = (connectorOptions(elements, said, choice.connection, unitsOf(ctx)) ?? fail(call, `${id} has no connection ${choice.connection}.`)).find((o) => o.productId === choice.product) ?? fail(call, `${choice.product} is not in ${id}'s library.`);
    if (!option.fits && !(typeof choice.despite === "string" && choice.despite.trim().length > 9)) fail(call, `${choice.product} does not pass: ${option.why.slice(0, 3).join(" ")} Choose another, or give despite with the engineer's reason.`);
    const encoded = { values: write({ ...met, product: choice.product, chosenFor: option.signature }) };
    store(ctx, el, encoded.values);
  },

  /**
   * State the wood member at a connection and check it with struct.wood_connected_member: its values, size, the holes or
   * the depth left, for the loads in one direction. The loads and the product's capacity under each are the set's own.
   * It is recorded with what it was checked for, so a changed reaction, product or member reads as stale; calling again
   * checks and records it anew. member: null takes it off. A failing or incomplete member is stored and says so.
   */
  connectionMember(ctx: ScriptContext, id: string, spec: { readonly connection: string; readonly direction: ConnectorDirection; readonly member: ConnectedMemberSpec | null }): ConnectionMemberInfo | null {
    const call = "structural.connectionMember";
    assertKnownOptions(spec, knownOptionKeys<typeof spec>({ connection: true, direction: true, member: true }), call);
    const el = setElement(ctx, call, id);
    const { settings, problems } = readConnectorSettings(el);
    if (problems.length) fail(call, `${id} can't be read: ${problems.join("; ")}.`);
    const units = unitsOf(ctx);
    const connection = connectorSetOf(elementsOf(ctx), el, units)?.connections.find((c) => c.id === spec.connection) ?? fail(call, `${id} has no connection ${spec.connection}.`);
    for (const k of ["nds", "method", "demands", "fastener", "mark"]) if (spec.member && k in spec.member) fail(call, `leave out ${k}: the model gives it.`);
    const others = (settings.memberSides ?? []).filter((m) => m.connection !== spec.connection || m.direction !== spec.direction);
    const stated = spec.member === null ? null : { connection: spec.connection, direction: spec.direction, member: { ...spec.member } };
    const read = stated ? memberSideOf(elementsOf(ctx), connection, stated) : null;
    const encoded = connectorSettingValues({ ...settings, memberSides: stated && read ? [...others, { ...stated, checkedFor: read.signature }] : others });
    if ("refused" in encoded) return fail(call, encoded.refused);
    store(ctx, el, encoded.values);
    return read ? memberInfo({ ...read, state: "current" }) : null;
  },

  /**
   * State the cast-in anchors under a connection, or under the sill of the lateral system's shear wall segments, and
   * check them with struct.wood_anchorage. The edition is the project's ACI 318 Code of Record and the loads are the
   * set's. ACI 318 takes strength-level loads: where the model's are ASD, give demands at strength level. It is recorded
   * with what it was checked for, and a change makes it stale. A passing, current one stands for the connection's
   * stated anchorage. A failing or incomplete one is stored and says so.
   */
  connectorAnchorage(ctx: ScriptContext, id: string, spec: ConnectorAnchorageSpec): ConnectorAnchorageInfo | null {
    const call = "structural.connectorAnchorage";
    assertKnownOptions(spec, knownOptionKeys<ConnectorAnchorageSpec>({ id: true, at: true, anchorage: true, kind: true, demands: true }), call);
    const el = setElement(ctx, call, id);
    const { settings, problems } = readConnectorSettings(el);
    if (problems.length) fail(call, `${id} can't be read: ${problems.join("; ")}.`);
    for (const k of ["aci", "load_level", "demands", "mark"]) if (spec.anchorage && k in spec.anchorage) fail(call, `leave ${k} out of anchorage: ${k === "demands" ? "give strength-level loads beside it" : "the model gives it"}.`);
    const others = (settings.anchorages ?? []).filter((a) => a.id !== spec.id);
    const zeros = { tension_lb: 0, along_lb: 0, across_lb: 0 };
    const stated: AnchorageSetting | null = spec.anchorage === null ? null : {
      id: spec.id, at: "sill" in spec.at ? { sill: [...spec.at.sill] } : { connection: spec.at.connection }, anchorage: { ...spec.anchorage },
      ...(spec.kind ? { kind: spec.kind } : {}), ...(spec.demands ? { demands: spec.demands.map((d) => ({ ...zeros, ...d })) } : {}),
    };
    const units = unitsOf(ctx);
    const save = (anchorages: readonly AnchorageSetting[]) => {
      const encoded = connectorSettingValues({ ...settings, anchorages });
      if ("refused" in encoded) return fail(call, encoded.refused);
      store(ctx, setElement(ctx, call, id), encoded.values);
      return connectorSetOf(elementsOf(ctx), setElement(ctx, call, id), units)?.anchorages.find((a) => a.id === spec.id);
    };
    if (!stated) { save(others); return null; }
    // Read once as stated to learn what it is checked for, then record that.
    const read = save([...others, stated]) ?? fail(call, `${spec.id} could not be read back.`);
    save([...others, { ...stated, checkedFor: read.signature }]);
    return anchorageInfo({ ...read, state: "current" });
  },
};
