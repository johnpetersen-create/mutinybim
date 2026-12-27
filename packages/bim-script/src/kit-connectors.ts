// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  CONNECTOR_CATEGORY, CONNECTOR_CLASS, connectorOptions, connectorPoints, connectorSetOf, connectorSets, connectorSettingValues, highestLevelOf, isConnectorSet, isGravityTransfer, isLateralSystem, readConnectorSettings, readTransferSettings,
  type ConnectorConnection, type ConnectorOption, type ConnectorProduct, type ConnectorScope, type PlacedPoint,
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
 * post tops and bases, shear wall chords. Demands are read from the gravity
 * load transfer and the lateral system. No rating is built in, and no product
 * is chosen, swapped or changed except by chooseConnector.
 */

export interface ConnectorSetSpec {
  /** The gravity transfer whose reactions, and the lateral system whose hold-down forces, are the demands; and each load's duration factor. */
  readonly scope: ConnectorScope;
  readonly library: Readonly<Record<string, ConnectorProduct>>;
  readonly connections: readonly ConnectorConnection[];
  /** Change this set; leave out to create one. */
  readonly id?: string;
}

export interface ConnectorPointInfo {
  /** The framing set or lateral system, and the member's key or chord, as a connection's `at` takes them. */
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

export interface ConnectorSetInfo {
  readonly id: string;
  readonly complete: boolean;
  readonly connections: readonly {
    readonly id: string; readonly product: string | null; readonly model: string | null; readonly places: readonly string[];
    readonly status: "ok" | "over" | "incomplete" | "not_chosen"; readonly choice: "none" | "unrecorded" | "current" | "stale"; readonly worst: number | null;
    readonly checks: readonly { readonly at: string; readonly load: string; readonly direction: string; readonly demandLb: number; readonly capacityLb: number | null; readonly ratio: number | null; readonly status: string; readonly how: string }[];
  }[];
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

function pointInfo(p: PlacedPoint): ConnectorPointInfo {
  const [set = "", key = "", end = ""] = p.kind === "chord" ? [p.id.slice(0, p.id.indexOf("/")), p.label, p.label.split(":")[1] ?? ""] : p.id.split("/");
  return {
    in: set, key, end, kind: p.kind, hung: p.hung, to: p.to.kind === "missing" ? `nothing (${p.to.id})` : `${p.to.kind} ${p.to.id}`,
    widthIn: round(p.widthIn), depthIn: round(p.depthIn), skewDeg: round(p.skewDeg, 10), slopeDeg: round(p.slopeDeg, 10),
    demands: p.demands.map((d) => ({ name: d.name, direction: d.direction, lb: Math.round(d.lb), basis: d.basis, duration: d.duration, timeEffect: d.timeEffect ?? null, source: d.source })), noDemand: p.noDemand,
  };
}

function info(ctx: ScriptContext, el: BimElement): ConnectorSetInfo {
  const r = connectorSetOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail("structural.connectorsOf", `${el.id} is not a wood connector set.`);
  return {
    id: r.id, complete: r.complete, unconnected: r.unconnected, findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })),
    connections: r.connections.map((c) => ({
      id: c.id, product: c.productId, model: c.product?.model ?? null, places: c.points.map((p) => p.id), status: c.status, choice: c.choice, worst: round(c.worst),
      checks: c.checks.map((k) => ({ at: k.point, load: k.demand.name, direction: k.demand.direction, demandLb: Math.round(k.demand.lb), capacityLb: k.capacity, ratio: round(k.ratio), status: k.status, how: k.how })),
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
    if (!gt && !lat) fail(call, "scope names a gravityTransfer, a lateralSystem or both: the demands are read from them.");
    const gtEl = gt ? elements[gt] : undefined;
    const latEl = lat ? elements[lat] : undefined;
    if (gt && !(gtEl && isGravityTransfer(gtEl))) fail(call, `${gt} is not a gravity transfer set (structural.gravityTransfer).`);
    if (lat && !(latEl && isLateralSystem(latEl))) fail(call, `${lat} is not a lateral system (structural.lateralSystem).`);
    const encoded = connectorSettingValues({ library: spec.library ?? {}, connections: spec.connections ?? [], scope: spec.scope });
    if ("refused" in encoded) return fail(call, encoded.refused);
    const had = spec.id === undefined ? undefined : elements[spec.id];
    if (had) {
      if (!isConnectorSet(had)) fail(call, `${had.id} is a ${had.kind}, not a wood connector set.`);
      ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
      return had.id;
    }
    const by = gtEl ?? latEl;
    if (by?.kind !== "component" || by.placement?.kind !== "point") return fail(call, `${gt ?? lat} has no place on a level.`);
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

  /** Where connectors can go: every member end, post top and base and shear wall chord of a set's transfer and lateral system, with its size, what it lands on and the load there. */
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
   * chosen anyway; its findings stay.
   */
  chooseConnector(ctx: ScriptContext, id: string, choice: { readonly connection: string; readonly product: string; readonly despite?: string }): void {
    const call = "structural.chooseConnector";
    assertKnownOptions(choice, knownOptionKeys<typeof choice>({ connection: true, product: true, despite: true }), call);
    const el = setElement(ctx, call, id);
    const elements = elementsOf(ctx);
    const option = (connectorOptions(elements, el, choice.connection, unitsOf(ctx)) ?? fail(call, `${id} has no connection ${choice.connection}.`)).find((o) => o.productId === choice.product) ?? fail(call, `${choice.product} is not in ${id}'s library.`);
    if (!option.fits && !(typeof choice.despite === "string" && choice.despite.trim().length > 9)) fail(call, `${choice.product} does not pass: ${option.why.slice(0, 3).join(" ")} Choose another, or give despite with the engineer's reason.`);
    const { settings, problems } = readConnectorSettings(el);
    if (problems.length) fail(call, `${id} can't be read: ${problems.join("; ")}.`);
    const encoded = connectorSettingValues({ ...settings, connections: settings.connections.map((c) => (c.id === choice.connection ? { ...c, product: choice.product, chosenFor: option.signature } : c)) });
    if ("refused" in encoded) return fail(call, encoded.refused);
    ctx.edit({ type: "set_element_values", elementIds: [el.id], values: encoded.values });
  },
};
