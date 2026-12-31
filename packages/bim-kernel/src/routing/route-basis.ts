// SPDX-License-Identifier: Apache-2.0
import { lengthText } from "../display-units";
import { rawRegistryWords } from "../ids";
import { reviewPartition } from "../responsibility/context";
import type { BimElement, Discipline, ModelState } from "../types";
import { packFittingFamily } from "../registry/fitting-family-point";
import type { PipeProduct, PipeProductSize } from "../registry/pipe-product-point";
import { tradeSizeEnvelope } from "./pipe/geometry";
import { pipeMaterialOf } from "./pipe/material-rows";
import { nominalText } from "./pipe/nominal-size";
import { pipeJointEndType, pipeJointLabel, pipeSizeIssue, pipeSpec } from "./pipe/specs";
import { inchSizeText, sameSize, systemRules } from "./rules";
import { linerSurface, runAirway, runOuterSize, type LinerSurface, type RunInsulation, type RunInsulationKind } from "./run-insulation";
import type { MepSystem, PipeMaterial, RunDomain, RunFitting, RunSegment, RunSize } from "./types";

type Piece = RunSegment | RunFitting;
type TradeRunSize = Extract<RunSize, { tradeSizeMm: number }>;
const IN = 25.4;
const MAX_MEMBERS = 2000;

const deleted = (element: BimElement) => "deleted" in element && element.deleted === true;
function isPiece(element: BimElement | undefined): element is Piece {
  return !!element && !deleted(element) && (element.kind === "run_segment" || element.kind === "run_fitting");
}
const textOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function tradeProductType(size: TradeRunSize): string {
  for (const [k, v] of Object.entries(size)) {
    if (k !== "shape" && k !== "tradeSizeMm" && typeof v === "string") return v;
  }
  return size.shape;
}

/** How a route member's size resolves against active product tables. */
export type RouteBasisStatus = "catalogue_row" | "envelope_only" | "size_not_in_catalogue" | "no_stock_product";

export interface RouteBasisEndType {
  readonly id: string;
  readonly label: string;
}

export interface RouteBasisInsulation {
  readonly kind: RunInsulationKind;
  readonly thicknessMm: number;
  readonly material: string | null;
  readonly rValue: number | null;
  readonly surface: LinerSurface | null;
}

export type RouteBasisAuthoredSize =
  | { readonly shape: "rect"; readonly widthMm: number; readonly heightMm: number; readonly openWallMm?: number }
  | { readonly shape: "oval"; readonly widthMm: number; readonly heightMm: number }
  | { readonly shape: "round"; readonly diameterMm: number }
  | { readonly shape: "pipe"; readonly nominalMm: number; readonly material: PipeMaterial; readonly spec: string | null; readonly materialId: string | null }
  | { readonly shape: TradeRunSize["shape"]; readonly tradeSizeMm: number; readonly productType: string };

export type RouteBasisEnvelope =
  | { readonly shape: "rect"; readonly widthMm: number; readonly heightMm: number }
  | { readonly shape: "oval"; readonly widthMm: number; readonly heightMm: number }
  | { readonly shape: "round"; readonly diameterMm: number };

export interface RouteBasisSizeResolution {
  readonly basis: RouteBasisStatus;
  readonly reason: string | null;
  readonly authoredSize: RouteBasisAuthoredSize;
  readonly productId: string | null;
  readonly productName: string | null;
  readonly standard: string | null;
  readonly materialId: string | null;
  readonly materialName: string | null;
  readonly schedule: string | null;
  readonly scheduleLabel: string | null;
  readonly pressureClass: string | null;
  readonly nominalMm: number | null;
  readonly nominalLabel: string | null;
  /** Resolved outside diameter from a product row or trade envelope, mm. Null when unresolved. */
  readonly outsideDiameterMm: number | null;
  /** Resolved inside diameter from a product row, mm. Null when unresolved. */
  readonly insideDiameterMm: number | null;
  /** Resolved wall thickness from a product row, mm. Null when unresolved. */
  readonly wallThicknessMm: number | null;
  /** Trade-size envelope basis when `basis` is `"envelope_only"`. */
  readonly envelopeBasis: "standard" | "upper_bound" | null;
  readonly endTypes: readonly RouteBasisEndType[];
  readonly defaultEndType: RouteBasisEndType | null;
  /** Physical outer envelope including external wrap; null when outside diameter is unresolved. */
  readonly outerEnvelope: RouteBasisEnvelope | null;
  /** Clear interior opening when lined (authored size less liner on both sides); null otherwise. */
  readonly clearInside: RouteBasisEnvelope | null;
}

export interface RouteBasisPort extends RouteBasisSizeResolution {
  readonly id: string;
}

export interface RouteBasisMember extends RouteBasisSizeResolution {
  readonly id: string;
  readonly kind: "run_segment" | "run_fitting";
  readonly systemId: string;
  readonly systemKind: string | null;
  readonly domain: RunDomain;
  readonly levelId: string;
  readonly insulation: RouteBasisInsulation | null;
  /** Set on fittings only. */
  readonly fittingType?: RunFitting["fittingType"];
  readonly family?: string | null;
  readonly familyName?: string | null;
  /** Resolved joint end type on a pipe fitting, or null when unset. */
  readonly joint?: RouteBasisEndType | null;
  /** Per-port catalogue resolution on fittings (e.g. both ends of a reducer). */
  readonly ports?: readonly RouteBasisPort[];
}

export interface RouteBasisInput {
  /** System id: inspects all live segments and fittings on it when `members` is omitted, or scopes `members` to it. */
  readonly system?: string;
  /** Explicit segment and fitting ids (1 to 2,000). Optional when `system` is given. */
  readonly members?: readonly string[];
}

export interface RouteBasisReview {
  readonly kind: "native_route_basis_review";
  readonly revision: number;
  readonly system: {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly domain: RunDomain;
    readonly discipline: Discipline;
    readonly reviewDiscipline: string;
  } | null;
  readonly members: readonly RouteBasisMember[];
  readonly excluded: readonly { readonly id: string; readonly reason: "missing" | "not_a_route_piece" | "different_system" }[];
  readonly counts: {
    readonly total: number;
    readonly catalogueRow: number;
    readonly envelopeOnly: number;
    readonly sizeNotInCatalogue: number;
    readonly noStockProduct: number;
  };
  readonly message: string;
  readonly notChecked: readonly string[];
}

const STATUS_SEVERITY: Readonly<Record<RouteBasisStatus, number>> = {
  catalogue_row: 0,
  envelope_only: 1,
  size_not_in_catalogue: 2,
  no_stock_product: 3,
};

function authoredSizeOf(size: RunSize): RouteBasisAuthoredSize {
  if ("tradeSizeMm" in size) {
    return { shape: size.shape, tradeSizeMm: size.tradeSizeMm, productType: tradeProductType(size) };
  }
  switch (size.shape) {
    case "rect":
      return { shape: "rect", widthMm: size.width, heightMm: size.height, ...(size.openWallMm !== undefined ? { openWallMm: size.openWallMm } : {}) };
    case "oval":
      return { shape: "oval", widthMm: size.width, heightMm: size.height };
    case "round":
      return { shape: "round", diameterMm: size.diameter };
    case "pipe":
      return { shape: "pipe", nominalMm: size.nominalMm, material: size.material, spec: size.spec ?? null, materialId: size.materialId ?? null };
  }
}

function insulationOf(insulation: RunInsulation | undefined): RouteBasisInsulation | null {
  if (!insulation) return null;
  return {
    kind: insulation.kind,
    thicknessMm: insulation.thicknessMm,
    material: insulation.material ?? null,
    rValue: insulation.rValue ?? null,
    surface: linerSurface(insulation),
  };
}

function envelopeFromSize(size: RunSize): RouteBasisEnvelope | null {
  switch (size.shape) {
    case "rect":
      return { shape: "rect", widthMm: size.width, heightMm: size.height };
    case "oval":
      return { shape: "oval", widthMm: size.width, heightMm: size.height };
    case "round":
      return { shape: "round", diameterMm: size.diameter };
    default:
      return null;
  }
}

function endTypeInfo(id: string): RouteBasisEndType {
  return { id, label: pipeJointLabel(id) ?? rawRegistryWords(id) };
}

function productEndTypes(product: PipeProduct): { readonly endTypes: readonly RouteBasisEndType[]; readonly defaultEndType: RouteBasisEndType } {
  return {
    endTypes: product.endTypes.map(endTypeInfo),
    defaultEndType: endTypeInfo(product.defaultEndType),
  };
}

function matchPipeRow(product: PipeProduct, nominalMm: number): PipeProductSize | null {
  return product.sizes.find((r) => Math.abs(r.nominalIn * IN - nominalMm) < 1) ?? null;
}

const um = (v: number) => Math.round(v * 1000) / 1000;

function resolveSizeBasis(
  size: RunSize,
  domain: RunDomain,
  sys: MepSystem | undefined,
  insulation: RunInsulation | undefined,
  unitSystem: "imperial" | "metric",
): RouteBasisSizeResolution {
  const authoredSize = authoredSizeOf(size);
  const empty = {
    productId: null,
    productName: null,
    standard: null,
    materialId: null,
    materialName: null,
    schedule: null,
    scheduleLabel: null,
    pressureClass: null,
    nominalMm: null,
    nominalLabel: null,
    outsideDiameterMm: null,
    insideDiameterMm: null,
    wallThicknessMm: null,
    envelopeBasis: null,
    endTypes: [] as readonly RouteBasisEndType[],
    defaultEndType: null,
    outerEnvelope: null as RouteBasisEnvelope | null,
    clearInside: null as RouteBasisEnvelope | null,
  };

  if (size.shape === "pipe") {
    const mat = pipeMaterialOf(size);
    const nominalLabel = nominalText(size, unitSystem, inchSizeText, false);
    // Resolve against the exact material id (never substitute a fallback material's product table).
    const product = pipeSpec(size.materialId ?? size.material, size.spec);
    if (!product) {
      const issue = pipeSizeIssue(size);
      const specText = size.spec ? ` (${size.spec.replace(/_/g, " ")})` : "";
      return {
        ...empty,
        basis: "no_stock_product",
        reason: issue ? `${issue}. Outside and inside diameters are not resolved from a stock catalogue row.` : `No stock product catalogue row is registered for ${mat.label}${specText}; outside and inside diameters are not resolved.`,
        authoredSize,
        materialId: mat.id,
        materialName: mat.label,
        schedule: size.spec ?? null,
        scheduleLabel: size.spec ? size.spec.replace(/_/g, " ") : null,
        nominalMm: size.nominalMm,
        nominalLabel,
      };
    }
    const { endTypes, defaultEndType } = productEndTypes(product);
    const row = matchPipeRow(product, size.nominalMm);
    const scheduleLabel = row?.designation ?? (product.specLabel || product.spec.replace(/_/g, " "));
    if (!row) {
      const issue = pipeSizeIssue(size);
      return {
        ...empty,
        basis: "size_not_in_catalogue",
        reason: issue ? `${issue}. Outside and inside diameters are not in the catalogue.` : `${product.name} does not list nominal size ${nominalLabel}; outside and inside diameters are not resolved.`,
        authoredSize,
        productId: product.id,
        productName: product.name,
        standard: product.standard,
        materialId: mat.id,
        materialName: mat.label,
        schedule: product.spec,
        scheduleLabel,
        pressureClass: product.pressureClass,
        nominalMm: size.nominalMm,
        nominalLabel,
        endTypes,
        defaultEndType,
      };
    }
    const wrapMm = insulation?.kind === "wrap" ? insulation.thicknessMm : 0;
    const outerDiameterMm = um(row.odMm + 2 * wrapMm);
    return {
      ...empty,
      basis: "catalogue_row",
      reason: null,
      authoredSize,
      productId: product.id,
      productName: product.name,
      standard: product.standard,
      materialId: mat.id,
      materialName: mat.label,
      schedule: product.spec,
      scheduleLabel,
      pressureClass: product.pressureClass,
      nominalMm: size.nominalMm,
      nominalLabel: row.label ?? nominalLabel,
      outsideDiameterMm: row.odMm,
      insideDiameterMm: row.idMm,
      wallThicknessMm: row.wallMm,
      endTypes,
      defaultEndType,
      outerEnvelope: { shape: "round", diameterMm: outerDiameterMm },
    };
  }

  if ("tradeSizeMm" in size) {
    const envelope = tradeSizeEnvelope(size);
    const materialId = tradeProductType(size);
    const materialName = materialId.toUpperCase();
    const nominalLabel = inchSizeText(size.tradeSizeMm);
    if (!envelope) {
      return {
        ...empty,
        basis: "no_stock_product",
        reason: `No stock product dimensions are tabulated for ${materialName} at trade size ${nominalLabel}; outside and inside diameters are not resolved.`,
        authoredSize,
        materialId,
        materialName,
        nominalMm: size.tradeSizeMm,
        nominalLabel,
      };
    }
    const odLabel = lengthText(envelope.diameterMm, unitSystem);
    return {
      ...empty,
      basis: "envelope_only",
      reason: envelope.basis === "standard"
        ? `Standard outside diameter (${odLabel}) is known from the ${materialName} trade-size envelope, but wall thickness, inside diameter and schedule are not resolved from a single stock product row.`
        : `Only an upper-bound outside diameter envelope (${odLabel}) is known for ${materialName} clearance; exact outside diameter, wall thickness and inside diameter are not resolved from a stock product row.`,
      authoredSize,
      materialId,
      materialName,
      nominalMm: size.tradeSizeMm,
      nominalLabel,
      outsideDiameterMm: envelope.diameterMm,
      envelopeBasis: envelope.basis,
      outerEnvelope: { shape: "round", diameterMm: envelope.diameterMm },
    };
  }

  if (domain === "profile" || (size.shape === "rect" && size.openWallMm !== undefined)) {
    const open = size.shape === "rect" && size.openWallMm !== undefined;
    return {
      ...empty,
      basis: "no_stock_product",
      reason: open
        ? "Open rectangular profile has no stock product catalogue row behind it; dimensions represent the authored section and wall thickness only."
        : "Enclosed rectangular profile has no stock product catalogue row behind it; dimensions represent the authored coordination envelope only.",
      authoredSize,
      outerEnvelope: envelopeFromSize(size),
    };
  }

  // Sheet-formed sections (rect, round, oval): authored dimensions with optional material and wrap/liner.
  const runMaterial = sys?.design?.material ?? null;
  const materialName = runMaterial ? rawRegistryWords(runMaterial) : null;
  const outer = envelopeFromSize(runOuterSize(size, insulation));
  const clearInside = insulation?.kind === "liner" ? envelopeFromSize(runAirway(size, insulation)) : null;
  const nominalMm = size.shape === "round" ? size.diameter : null;
  const nominalLabel = size.shape === "round" ? (unitSystem === "metric" ? lengthText(size.diameter, unitSystem) : inchSizeText(size.diameter)) : null;
  const shapeWord = size.shape === "round" ? "Round" : size.shape === "oval" ? "Flat oval" : "Rectangular";
  return {
    ...empty,
    basis: "no_stock_product",
    reason: `${shapeWord} section has no stock product catalogue row behind it; wall gauge, seam class and manufacturer cut sheet are not resolved from a catalogue.`,
    authoredSize,
    materialId: runMaterial,
    materialName,
    nominalMm,
    nominalLabel,
    outerEnvelope: outer,
    clearInside,
  };
}

function summarizeFittingPorts(
  ports: readonly RouteBasisPort[],
  rawSizes: readonly RunSize[],
): RouteBasisSizeResolution {
  const first = ports[0];
  if (!first) {
    return {
      basis: "no_stock_product",
      reason: "Fitting has no sized ports, so no stock product row can be resolved for it.",
      authoredSize: { shape: "round", diameterMm: 0 },
      productId: null,
      productName: null,
      standard: null,
      materialId: null,
      materialName: null,
      schedule: null,
      scheduleLabel: null,
      pressureClass: null,
      nominalMm: null,
      nominalLabel: null,
      outsideDiameterMm: null,
      insideDiameterMm: null,
      wallThicknessMm: null,
      envelopeBasis: null,
      endTypes: [],
      defaultEndType: null,
      outerEnvelope: null,
      clearInside: null,
    };
  }
  let worst = first.basis;
  for (const p of ports) {
    if (STATUS_SEVERITY[p.basis] > STATUS_SEVERITY[worst]) worst = p.basis;
  }
  const sameProduct = ports.every((p) => p.productId === first.productId);
  const sameMaterial = ports.every((p) => p.materialId === first.materialId);
  const sameSchedule = ports.every((p) => p.schedule === first.schedule);
  const firstRaw = rawSizes[0];
  const uniformSize = firstRaw !== undefined && rawSizes.every((s) => sameSize(s, firstRaw));
  const reasons = [...new Set(ports.flatMap((p) => (p.reason ? [p.reason] : [])))];
  return {
    basis: worst,
    reason: reasons.length ? reasons.join(" ") : null,
    authoredSize: first.authoredSize,
    productId: sameProduct ? first.productId : null,
    productName: sameProduct ? first.productName : null,
    standard: sameProduct ? first.standard : null,
    materialId: sameMaterial ? first.materialId : null,
    materialName: sameMaterial ? first.materialName : null,
    schedule: sameSchedule ? first.schedule : null,
    scheduleLabel: sameSchedule ? first.scheduleLabel : null,
    pressureClass: sameProduct ? first.pressureClass : null,
    nominalMm: uniformSize ? first.nominalMm : null,
    nominalLabel: uniformSize ? first.nominalLabel : null,
    outsideDiameterMm: uniformSize ? first.outsideDiameterMm : null,
    insideDiameterMm: uniformSize ? first.insideDiameterMm : null,
    wallThicknessMm: uniformSize ? first.wallThicknessMm : null,
    envelopeBasis: uniformSize ? first.envelopeBasis : null,
    endTypes: sameProduct ? first.endTypes : [],
    defaultEndType: sameProduct ? first.defaultEndType : null,
    outerEnvelope: uniformSize ? first.outerEnvelope : null,
    clearInside: uniformSize ? first.clearInside : null,
  };
}

/**
 * Read-only catalogue basis review for a bounded set of route members or one system.
 * Reports the exact product row each member's size resolves to, or states explicitly
 * when no stock product or catalogue row backs it. Never fabricates diameters or specs.
 */
export function reviewRouteBasis(
  model: Pick<ModelState, "revision" | "elements" | "settings">,
  input: RouteBasisInput,
  observe: (id: string) => void = () => undefined,
): RouteBasisReview {
  if (!input || (input.system === undefined && input.members === undefined)) {
    throw new Error("Specify a system id, a list of route member ids, or both.");
  }
  const { elements } = model;
  const read = (id: string) => {
    const element = elements[id];
    if (element && !deleted(element)) observe(id);
    return element;
  };
  let scopedSystem: MepSystem | null = null;
  if (input.system !== undefined) {
    const sys = read(input.system);
    if (sys?.kind !== "mep_system" || deleted(sys)) throw new Error("Select an existing system by its exact id.");
    scopedSystem = sys;
  }

  const excluded: { id: string; reason: "missing" | "not_a_route_piece" | "different_system" }[] = [];
  const selected: Piece[] = [];

  if (input.members !== undefined) {
    if (!input.members.length || input.members.length > MAX_MEMBERS) {
      throw new Error(`Select between one and ${MAX_MEMBERS.toLocaleString("en-US")} route members.`);
    }
    if (new Set(input.members).size !== input.members.length) {
      throw new Error("Select each route member once.");
    }
    for (const id of [...input.members].sort(textOrder)) {
      const row = read(id);
      if (!row || deleted(row)) excluded.push({ id, reason: "missing" });
      else if (!isPiece(row)) excluded.push({ id, reason: "not_a_route_piece" });
      else if (scopedSystem && row.systemId !== scopedSystem.id) excluded.push({ id, reason: "different_system" });
      else selected.push(row);
    }
  } else if (scopedSystem) {
    const found: Piece[] = [];
    for (const el of Object.values(elements)) {
      if (!isPiece(el) || el.systemId !== scopedSystem.id) continue;
      observe(el.id);
      found.push(el);
    }
    if (found.length > MAX_MEMBERS) {
      throw new Error(`System ${scopedSystem.id} has ${found.length} route members (limit ${MAX_MEMBERS}). Pass an explicit members list.`);
    }
    found.sort((a, b) => textOrder(a.id, b.id));
    selected.push(...found);
  }

  const unitSystem = model.settings.unitSystem ?? "imperial";
  const systemsById = new Map<string, MepSystem>();
  if (scopedSystem) systemsById.set(scopedSystem.id, scopedSystem);
  const systemOf = (systemId: string): MepSystem | undefined => {
    const cached = systemsById.get(systemId);
    if (cached) return cached;
    const el = read(systemId);
    if (el?.kind === "mep_system" && !deleted(el)) {
      systemsById.set(systemId, el);
      return el;
    }
    return undefined;
  };

  const members: RouteBasisMember[] = selected.map((row) => {
    const sys = systemOf(row.systemId);
    const ins = insulationOf(row.insulation);
    if (row.kind === "run_segment") {
      const resolved = resolveSizeBasis(row.size, row.domain, sys, row.insulation, unitSystem);
      return {
        id: row.id,
        kind: "run_segment",
        systemId: row.systemId,
        systemKind: sys?.systemKind ?? null,
        domain: row.domain,
        levelId: row.levelId,
        insulation: ins,
        ...resolved,
      };
    }

    const family = row.family ?? null;
    const familyName = family ? (packFittingFamily(family)?.name ?? null) : null;
    const jointId = row.domain === "pipe" ? pipeJointEndType(row.params) : undefined;
    const joint = jointId ? endTypeInfo(jointId) : null;

    let rawSizes: RunSize[] = row.ports.map((p) => p.size);
    let ports: RouteBasisPort[] = row.ports.map((p) => ({
      id: p.id,
      ...resolveSizeBasis(p.size, row.domain, sys, row.insulation, unitSystem),
    }));

    // Hosted inline items with no open ports inherit the host segment's size when present.
    if (ports.length === 0 && row.host) {
      const host = read(row.host.segmentId);
      if (host?.kind === "run_segment" && !deleted(host)) {
        rawSizes = [host.size];
        ports = [{ id: "host", ...resolveSizeBasis(host.size, row.domain, sys, row.insulation ?? host.insulation, unitSystem) }];
      }
    }

    const summary = summarizeFittingPorts(ports, rawSizes);
    return {
      id: row.id,
      kind: "run_fitting",
      systemId: row.systemId,
      systemKind: sys?.systemKind ?? null,
      domain: row.domain,
      levelId: row.levelId,
      insulation: ins,
      fittingType: row.fittingType,
      family,
      familyName,
      joint,
      ports,
      ...summary,
    };
  });

  const singleSystem = scopedSystem ?? (() => {
    const ids = [...new Set(members.map((m) => m.systemId))];
    const onlyId = ids.length === 1 ? ids[0] : undefined;
    return onlyId !== undefined ? (systemOf(onlyId) ?? null) : null;
  })();

  const systemSummary = singleSystem ? (() => {
    const rules = systemRules(singleSystem.systemKind);
    return {
      id: singleSystem.id,
      name: singleSystem.name,
      kind: singleSystem.systemKind,
      domain: singleSystem.domain,
      discipline: rules.discipline,
      reviewDiscipline: reviewPartition(singleSystem).discipline,
    };
  })() : null;

  let catalogueRow = 0;
  let envelopeOnly = 0;
  let sizeNotInCatalogue = 0;
  let noStockProduct = 0;
  for (const m of members) {
    if (m.basis === "catalogue_row") catalogueRow++;
    else if (m.basis === "envelope_only") envelopeOnly++;
    else if (m.basis === "size_not_in_catalogue") sizeNotInCatalogue++;
    else noStockProduct++;
  }
  const counts = { total: members.length, catalogueRow, envelopeOnly, sizeNotInCatalogue, noStockProduct };

  const parts: string[] = [];
  if (catalogueRow) parts.push(`${catalogueRow} resolved to stock catalogue row${catalogueRow === 1 ? "" : "s"}`);
  if (envelopeOnly) parts.push(`${envelopeOnly} with trade-size outside diameter envelope only`);
  if (sizeNotInCatalogue) parts.push(`${sizeNotInCatalogue} with size not listed in the catalogue`);
  if (noStockProduct) parts.push(`${noStockProduct} with no stock product behind ${noStockProduct === 1 ? "it" : "them"}`);
  const message = counts.total === 0
    ? scopedSystem ? `System "${scopedSystem.name}" has no route members to review.` : "No matching route members to review."
    : `${counts.total} route member${counts.total === 1 ? "" : "s"} reviewed: ${parts.join("; ")}.`;

  const notChecked = [
    "Published product dimensions are nominal; manufacturer tolerances, cut sheets, ratings and code compliance are not verified.",
    "Connectivity, clearance, supports, pressure loss and fabrication take-outs are not checked by this read.",
  ];

  return {
    kind: "native_route_basis_review",
    revision: model.revision,
    system: systemSummary,
    members,
    excluded,
    counts,
    message,
    notChecked,
  };
}
