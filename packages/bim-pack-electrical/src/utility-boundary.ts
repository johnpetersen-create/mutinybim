// SPDX-License-Identifier: Apache-2.0
import {
  builtinPartType, FormulaError, handoffSourceReceipt, isLiveElement, linkAdapterId, partBaseMm, placementOf, resolveConnectors,
  type HandoffSourcePin, type HandoffSourceReceipt, type HandoffValue, type ModelState,
} from "@permitzip/bim-kernel";
import { currencyMinorDigits, isCurrencyCode, type MoneyAmount } from "@permitzip/bim-units";

/**
 * A read-only utility service boundary for a handoff (#2348). It names the service point as a native part and
 * electrical connector, keeps the utility side's and the customer side's stated scope apart, reads the receiving
 * equipment, and lists the inputs still outstanding. The project's estimate and the utility's charge stay two
 * separate amounts with their own pins: never converted, added or compared. It is not a service size, an
 * availability answer or a cost.
 */

export interface UtilityEndpoint {
  readonly partId: string;
  readonly connectorId: string;
}

/** An amount someone stated, with the page it is on. */
export interface UtilityAmountInput {
  readonly reference: string;
  readonly amount: MoneyAmount;
  readonly source: HandoffSourcePin;
}

export interface UtilityBoundaryInput {
  readonly servicePoint: {
    /** What the project calls the point where responsibility changes. */
    readonly identifier: string;
    /** The part and its electrical connector at that point. */
    readonly endpoint: UtilityEndpoint;
    /** What the utility side provides, in words, as stated. */
    readonly utilitySide: string;
    /** What the customer side provides, in words, as stated. */
    readonly customerSide: string;
    /** The page that names the point. */
    readonly source?: HandoffSourcePin;
  };
  /** The equipment that receives the service. It can be the service point's own part and connector. */
  readonly receiving: UtilityEndpoint;
  /** A modeled feeder from the service point's part to the receiving equipment, when they are different parts. */
  readonly feederId?: string;
  /** The project's own estimate. */
  readonly estimate?: UtilityAmountInput;
  /** A charge the utility issued, with who issued it. */
  readonly utilityCharge?: UtilityAmountInput & { readonly issuedBy: string };
  /** Inputs the connection still needs, each with the page that answers it once there is one. */
  readonly requiredInputs?: readonly { readonly id: string; readonly description: string; readonly source?: HandoffSourcePin }[];
}

export interface UtilityEndpointReceipt extends UtilityEndpoint {
  /** `read`, or why not: the part (or its type) isn't in the model, it has no such electrical connector, or a formula cannot be evaluated. */
  readonly state: "read" | "not_in_model" | "not_electrical" | "formula_error";
  readonly mark: string | null;
  readonly levelId: string | null;
  /** The part's insertion point and base elevation, not a surveyed connection point. */
  readonly at: { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length">; readonly z: HandoffValue<"length"> } | null;
  readonly voltage?: HandoffValue<"voltage">;
  readonly poles?: number;
}

export interface UtilityAmountReceipt {
  readonly reference: string;
  /** The amount as stated, when it is a whole number of minor units in a currency code; never converted. */
  readonly amount: MoneyAmount | null;
  readonly source: HandoffSourceReceipt;
  /** True only when the amount is usable and its pin matches the saved page. */
  readonly evidenced: boolean;
}

export interface UtilityBoundaryReport {
  readonly schema: "electrical-utility-boundary/1";
  readonly purpose: "boundary_only";
  readonly snapshot: { readonly modelId: string; readonly revision: number };
  readonly servicePoint: {
    readonly identifier: string;
    readonly endpoint: UtilityEndpointReceipt;
    readonly utilitySide: string;
    readonly customerSide: string;
    readonly source: HandoffSourceReceipt | null;
  };
  readonly receiving: UtilityEndpointReceipt;
  /** The service point is on the receiving equipment's own connector. */
  readonly sameEquipment: boolean;
  readonly feeder: { readonly id: string; readonly state: "ties_them" | "different_ends" | "not_a_feeder" } | null;
  readonly estimate: UtilityAmountReceipt | null;
  readonly utilityCharge: (UtilityAmountReceipt & { readonly issuedBy: string }) | null;
  readonly requiredInputs: readonly {
    readonly id: string; readonly description: string; readonly source: HandoffSourceReceipt | null; readonly status: "supplied" | "outstanding";
  }[];
  /** `ready_for_review` when nothing is missing; still not a service size or a utility answer. */
  readonly state: "unverified" | "ready_for_review";
  readonly missing: readonly string[];
}

export const UTILITY_BOUNDARY_MAX_INPUTS = 20;

const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const endpointOk = (e: UtilityEndpoint | undefined) => !!e && text(e.partId) && text(e.connectorId);
const mm = (value: number): HandoffValue<"length"> => ({ kind: "length", unit: "mm", value });

/** A problem with the input itself, in words; null when it can be read. */
export function utilityBoundaryInputProblem(input: UtilityBoundaryInput): string | null {
  const point = input.servicePoint;
  if (!point || !text(point.identifier) || !text(point.utilitySide) || !text(point.customerSide)) {
    return "Name the service point and what the utility side and the customer side each provide.";
  }
  if (!endpointOk(point.endpoint)) return "Name the service point's part and its electrical connector.";
  if (!endpointOk(input.receiving)) return "Name the receiving equipment's part and its electrical connector.";
  if (input.feederId !== undefined && !text(input.feederId)) return "Give the feeder's ID, or leave it out.";
  if (input.estimate && !text(input.estimate.reference)) return "Give the estimate a reference.";
  if (input.utilityCharge && (!text(input.utilityCharge.reference) || !text(input.utilityCharge.issuedBy))) {
    return "Give the utility's charge a reference and say who issued it.";
  }
  const inputs = input.requiredInputs ?? [];
  if (inputs.length > UTILITY_BOUNDARY_MAX_INPUTS) return `List at most ${UTILITY_BOUNDARY_MAX_INPUTS} outstanding inputs.`;
  const ids = new Set<string>();
  for (const row of inputs) {
    if (!text(row.id) || !text(row.description)) return "Give each outstanding input an ID and a description.";
    if (ids.has(row.id)) return `Input "${row.id}" is listed twice.`;
    ids.add(row.id);
  }
  return null;
}

function readEndpoint(model: ModelState, endpoint: UtilityEndpoint): UtilityEndpointReceipt {
  const none = { partId: endpoint.partId, connectorId: endpoint.connectorId, mark: null, levelId: null, at: null };
  const part = Object.hasOwn(model.elements, endpoint.partId) ? model.elements[endpoint.partId] : undefined;
  if (!isLiveElement(part) || part.kind !== "part") return { ...none, state: "not_in_model" };
  const type = Object.hasOwn(model.elements, part.typeId) ? model.elements[part.typeId] : undefined;
  // A stored record supersedes the library, even if it has since been removed.
  const def = type === undefined ? builtinPartType(part.typeId)?.definition
    : isLiveElement(type) && type.kind === "part_type" ? type.definition : undefined;
  if (!def) return { ...none, state: "not_in_model" };
  const placement = placementOf(part);
  const level = placement.state === "placed" && Object.hasOwn(model.elements, placement.levelId) ? model.elements[placement.levelId] : undefined;
  const placed = {
    ...none,
    mark: part.mark ?? null,
    ...(placement.state === "placed" && isLiveElement(level) && level.kind === "level" && Number.isFinite(level.elevationMm)
      ? { levelId: placement.levelId, at: { x: mm(placement.position.x), y: mm(placement.position.y), z: mm(partBaseMm(model, placement)) } }
      : {}),
  };
  if (!def.connectors.some((c) => c.domain === "electrical" && c.id === endpoint.connectorId)) return { ...placed, state: "not_electrical" };
  try {
    const port = resolveConnectors(def, part.values, endpoint.connectorId)[0];
    if (!port) return { ...placed, state: "not_electrical" };
    const v = port.voltage;
    return {
      ...placed, state: "read",
      ...(v !== undefined && Number.isFinite(v) && v > 0 ? { voltage: { kind: "voltage" as const, value: v, unit: "V" as const } } : {}),
      ...(port.poles === undefined ? {} : { poles: port.poles }),
    };
  } catch (error) {
    if (!(error instanceof FormulaError)) throw error;
    return { ...placed, state: "formula_error" };
  }
}

function endpointGaps(what: string, e: UtilityEndpointReceipt, model: ModelState): string[] {
  const part = model.elements[e.partId];
  if (e.state === "not_in_model") {
    if (isLiveElement(part) && part.kind === "part") return [`The ${what} ${e.partId} has no available part type.`];
    return [`The ${what} ${e.partId} isn't in the model.`];
  }
  if (e.state === "not_electrical") return [`The ${what} ${e.partId} has no electrical connector ${e.connectorId}.`];
  if (e.state === "formula_error") return [`The ${what} ${e.partId} has a formula that could not be evaluated for connector ${e.connectorId}.`];
  const out: string[] = [];
  if (part?.kind === "part" && part.planned !== undefined) out.push(`The ${what} ${e.partId} is planned but not yet placed.`);
  else if (!e.at) out.push(`The ${what} ${e.partId} is on a level that isn't in the model.`);
  return out;
}

function amountOf(model: ModelState, input: UtilityAmountInput): UtilityAmountReceipt {
  const source = handoffSourceReceipt(model, input.source);
  const given = input.amount as Partial<MoneyAmount> | undefined;
  const wellFormed = !!given && typeof given.currency === "string" && isCurrencyCode(given.currency)
    && typeof given.minor === "number" && Number.isSafeInteger(given.minor) && given.minor >= 0;
  const amount = wellFormed ? { minor: given.minor as number, currency: given.currency as string } : null;
  return { reference: input.reference.trim(), amount, source, evidenced: amount !== null && source.status === "pinned" };
}

/** An amount in words, in its own currency: `18,500.00 USD`. */
export function utilityAmountText(amount: MoneyAmount): string {
  const digits = currencyMinorDigits(amount.currency);
  // Split the integer before formatting so large amounts cannot round away a minor unit.
  const raw = Math.abs(amount.minor).toString().padStart(digits + 1, "0");
  const whole = Number(raw.slice(0, raw.length - digits)).toLocaleString("en-US");
  const fraction = digits ? `.${raw.slice(-digits)}` : "";
  return `${amount.minor < 0 ? "-" : ""}${whole}${fraction} ${amount.currency}`;
}

/** The utility boundary on a saved model. Call `utilityBoundaryInputProblem` first. */
export function utilityBoundaryReport(model: ModelState, input: UtilityBoundaryInput): UtilityBoundaryReport {
  const point = input.servicePoint;
  const endpoint = readEndpoint(model, point.endpoint);
  const receiving = readEndpoint(model, input.receiving);
  const source = point.source ? handoffSourceReceipt(model, point.source) : null;
  const sameEquipment = point.endpoint.partId === input.receiving.partId && point.endpoint.connectorId === input.receiving.connectorId;
  const missing: string[] = [...endpointGaps("service point", endpoint, model)];
  if (!sameEquipment) missing.push(...endpointGaps("receiving equipment", receiving, model));
  if (!source) missing.push("No page names the service point.");
  else if (source.status !== "pinned") missing.push(`The page that names the service point is ${source.status}.`);

  let feeder: UtilityBoundaryReport["feeder"] = null;
  if (input.feederId !== undefined) {
    const link = Object.hasOwn(model.elements, input.feederId) ? model.elements[input.feederId] : undefined;
    if (!isLiveElement(link) || link.kind !== "service_link" || linkAdapterId(link) !== "electrical" || link.role !== "feeder") {
      feeder = { id: input.feederId, state: "not_a_feeder" };
      missing.push(`${input.feederId} isn't an electrical feeder in the model.`);
    } else {
      const member = link.members.length === 1 ? link.members[0] : undefined;
      const ties = link.source.elementId === point.endpoint.partId && member?.elementId === input.receiving.partId
        && (member.connector ?? input.receiving.connectorId) === input.receiving.connectorId;
      feeder = { id: input.feederId, state: ties ? "ties_them" : "different_ends" };
      if (!ties) missing.push(`Feeder ${input.feederId} doesn't run from ${point.endpoint.partId} to ${input.receiving.partId} connector ${input.receiving.connectorId}.`);
    }
  } else if (!sameEquipment && point.endpoint.partId !== input.receiving.partId) {
    missing.push(`No modeled feeder was named from ${point.endpoint.partId} to the receiving equipment ${input.receiving.partId}.`);
  }

  const estimate = input.estimate ? amountOf(model, input.estimate) : null;
  const charge = input.utilityCharge ? { ...amountOf(model, input.utilityCharge), issuedBy: input.utilityCharge.issuedBy.trim() } : null;
  for (const [what, got] of [["estimate", estimate], ["utility's charge", charge]] as const) {
    if (!got) missing.push(what === "estimate" ? "No project estimate was supplied." : "No charge issued by the utility was supplied. An estimate is not that charge.");
    else if (!got.amount) missing.push(`The ${what} isn't a whole number of minor units in a currency code.`);
    else if (got.source.status !== "pinned") missing.push(`The ${what}'s page is ${got.source.status}, so its amount isn't evidenced.`);
  }

  const requiredInputs = (input.requiredInputs ?? []).map(({ id, description, source: pin }) => {
    const receipt = pin ? handoffSourceReceipt(model, pin) : null;
    return { id, description, source: receipt, status: receipt?.status === "pinned" ? "supplied" as const : "outstanding" as const };
  });
  const open = requiredInputs.filter((r) => r.status === "outstanding").map((r) => r.id);
  if (open.length) missing.push(`Outstanding inputs: ${open.join(", ")}.`);

  return {
    schema: "electrical-utility-boundary/1",
    purpose: "boundary_only",
    snapshot: { modelId: model.modelId, revision: model.revision },
    servicePoint: { identifier: point.identifier.trim(), endpoint, utilitySide: point.utilitySide.trim(), customerSide: point.customerSide.trim(), source },
    receiving,
    sameEquipment,
    feeder,
    estimate,
    utilityCharge: charge,
    requiredInputs,
    state: missing.length ? "unverified" : "ready_for_review",
    missing,
  };
}
