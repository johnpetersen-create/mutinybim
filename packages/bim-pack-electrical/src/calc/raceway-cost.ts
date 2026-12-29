// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CONDUCTOR_SIZES, q, type NecEdition } from "@permitzip/bim-calc";
import { isLiveElement, measureElement, type ModelState } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-kernel/packs";
import { addMoney, decimalRatio, measure, measureIn, money, roundMinorRatio, UnitError, type MoneyAmount } from "@permitzip/bim-units";
import { modelCodeOutsideNec } from "../connections/recorded-code";
import { recordedNec } from "./modeled-fill";
import { conductorAmpacity, effectiveImpedance, installedConduitFill, isStandardRating, protection, voltageDrop } from "./nec";

// Alternatives are complete inventories of ordinary two-wire circuits on
// proposed runs. A template contributes only its measured length. Neither
// its installed size nor the circuits already in it are design inputs.
const id = z.string().trim().min(1).max(200);
const size = z.enum(CONDUCTOR_SIZES);
const metric = z.int().positive();
const quoted = z.int().nonnegative().optional();
const rate = { materialMinorPerM: quoted, laborMinorPerM: quoted };
const group = z.strictObject({
  segmentIds: z.array(id).min(1).max(64),
  extraLengthM: z.number().nonnegative().optional(),
  metric,
  circuits: z.array(z.strictObject({ id, size })).min(1).max(24),
});
const input = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  rateSource: z.string().trim().min(1).max(400),
  wastePct: z.number().min(0).max(100),
  ambientC: z.number().min(-40).max(85),
  terminalC: z.union([z.literal(60), z.literal(75)]),
  maxDropPct: z.number().positive().max(100),
  circuits: z.array(z.strictObject({
    id, breakerA: z.int().min(15).max(100), loadA: z.number().positive(), volts: z.number().positive().max(1000),
    powerFactor: z.number().min(0.5).max(1),
  })).min(1).max(24),
  wire: z.array(z.strictObject({ size, ...rate })).max(32),
  emt: z.array(z.strictObject({ metric, ...rate })).max(32),
  alternatives: z.array(z.strictObject({
    id, hardwareMinor: quoted, laborMinor: quoted, groups: z.array(group).min(1).max(24),
  })).min(2).max(12),
});
type Study = z.infer<typeof input>;
type Alternative = Study["alternatives"][number];
type Group = Alternative["groups"][number];
type Rate = Study["wire"][number] | Study["emt"][number];
type Model = Pick<ModelState, "elements">;

// Carry the measured decimals through wire count and material waste. Rounding a
// binary product such as 3 × 1.005 m can lose a cent and change the winner.
type Metres = ReturnType<typeof decimalRatio>;

function asNumber({ numerator, denominator }: Metres): number {
  // All denominators are powers of ten, including quantities with waste.
  return Number(`${numerator}e-${String(denominator).length - 1}`);
}

function takeLength(model: Model, g: Group): Metres | null {
  if (new Set(g.segmentIds).size !== g.segmentIds.length) return null;
  const parts = [decimalRatio(String(g.extraLengthM ?? 0))];
  for (const key of g.segmentIds) {
    const segment = model.elements[key];
    if (!isLiveElement(segment) || segment.kind !== "run_segment" || segment.domain !== "conduit") return null;
    const m = measureElement(model.elements, segment)?.values["qto.length"];
    if (m === undefined || !Number.isFinite(m) || m <= 0) return null;
    parts.push(decimalRatio(String(m)));
  }
  const denominator = parts.reduce((d, part) => part.denominator > d ? part.denominator : d, 1n);
  const numerator = parts.reduce((n, part) => n + part.numerator * (denominator / part.denominator), 0n);
  return numerator <= 3048n * denominator ? { numerator, denominator } : null;
}

function screen(model: Model, nec: NecEdition, spec: Study, option: Alternative) {
  const issues: string[] = [];
  const remaining = new Map(spec.circuits.map(c => [c.id, c]));
  const lines: { item: string; lengthM: number; purchaseM: number; material: MoneyAmount; labor: MoneyAmount }[] = [];
  const waste = decimalRatio(String(spec.wastePct));
  const percent = 100n * waste.denominator;
  function price(rate: number, length: Metres) {
    const minor = roundMinorRatio(BigInt(rate) * length.numerator, length.denominator, "half-away-from-zero");
    return money(Number(minor), spec.currency);
  }
  function extend(item: string, length: Metres, count: 1 | 3, rate?: Rate) {
    if (rate?.laborMinorPerM === undefined || rate.materialMinorPerM === undefined) {
      issues.push(`Missing material or installation rate for ${item}.`);
      return;
    }
    const installed = { numerator: length.numerator * BigInt(count), denominator: length.denominator };
    const purchased = { numerator: installed.numerator * (percent + waste.numerator), denominator: installed.denominator * percent };
    const material = price(rate.materialMinorPerM, purchased);
    const labor = price(rate.laborMinorPerM, installed);
    lines.push({ item, lengthM: asNumber(installed), purchaseM: asNumber(purchased), material, labor });
  }
  const groups = option.groups.map((g, index) => {
    const length = takeLength(model, g);
    const lengthM = length && asNumber(length);
    const label = `Run ${index + 1}`;
    if (length === null) issues.push(`${label}: select distinct measurable conduit segments up to 10,000 ft total.`);
    else extend(`${label} EMT ${g.metric}`, length, 1, spec.emt.find(t => t.metric === g.metric));
    const currentCarrying = 2 * g.circuits.length;
    // Each circuit has two current-carrying wires and its own full-size
    // equipment ground. The latter affects fill and price only.
    const fill = installedConduitFill(nec, "emt", g.metric, g.circuits.map(c => ({
      size: c.size, insulation: "THHN", count: 3, role: c.id,
    })));
    if (fill.status !== "within_limit") issues.push(`${label}: EMT fill ${fill.status}.`);
    const circuits = g.circuits.map(({ id, size }) => {
      const c = remaining.get(id);
      remaining.delete(id);
      const amp = conductorAmpacity(nec, {
        size, material: "copper", insulationTempC: 90, terminalTempC: spec.terminalC,
        ambientC: spec.ambientC, currentCarrying,
      });
      if (!c) issues.push(`${label}: unknown or repeated circuit ${id}.`);
      else if (amp.allowable === null || !protection(nec, size, "copper", amp.allowable, c.breakerA, true).ok) {
        issues.push(`${id}: check adjusted ampacity and breaker protection.`);
      }
      if (length !== null) extend(`${id} Cu THHN ${size}`, length, 3, spec.wire.find(t => t.size === size));
      const z9 = c && effectiveImpedance(nec, size, "copper", "steel", c.powerFactor);
      const dropPct = c && z9 && lengthM !== null
        ? voltageDrop(z9.ze, q(c.loadA, "A"), q(measureIn(measure("length", lengthM, "m"), "ft"), "ft"), q(c.volts, "V"), 1).pct
        : null;
      if (dropPct === null || !Number.isFinite(dropPct) || dropPct > spec.maxDropPct) issues.push(`${id}: check voltage drop.`);
      return { id, size, allowableA: amp.allowable, dropPct, adjustment: amp.adjustmentFactor };
    });
    return { metric: g.metric, currentCarrying, lengthM, fill: fill.status, fillPct: fill.status === "unverified" ? null : fill.usedPct, circuits };
  });
  if (remaining.size) issues.push(`Omitted circuits: ${[...remaining.keys()].join(", ")}.`);
  let total: MoneyAmount | null = null;
  if (option.hardwareMinor === undefined || option.laborMinor === undefined) {
    issues.push("Supply fittings and supports plus their installation and any fixed labor.");
  } else if (!issues.length) {
    total = addMoney(money(option.hardwareMinor, spec.currency), money(option.laborMinor, spec.currency));
    for (const line of lines) total = addMoney(total, addMoney(line.material, line.labor));
  }
  return { id: option.id, total, issues, groups, lines, hardwareMinor: option.hardwareMinor, laborMinor: option.laborMinor };
}

const distinct = (items: readonly (string | number)[]) => new Set(items).size === items.length;

/** Read only. Rates belong to this comparison and never to the model. */
export function compareRacewayCosts(model: Model, request: unknown) {
  const parsed = input.safeParse(request);
  if (!parsed.success) return { refused: `Check raceway options at ${parsed.error.issues[0]?.path.join(".")}.` };
  const spec = parsed.data;
  const nec = recordedNec(model.elements);
  if (!nec || modelCodeOutsideNec(model)) return { refused: "Confirm one supported NEC edition. Check amendments separately." };
  if (!distinct(spec.circuits.map(c => c.id)) || !distinct(spec.alternatives.map(a => a.id)) ||
      !distinct(spec.wire.map(w => w.size)) || !distinct(spec.emt.map(t => t.metric))) {
    return { refused: "Use distinct circuit and alternative IDs and one rate per size." };
  }
  if (spec.circuits.some(c => !isStandardRating(nec, c.breakerA) || c.loadA > c.breakerA)) {
    return { refused: "Check each design load and standard breaker rating." };
  }
  // Bound work independently of the model size, even for malformed options.
  if (spec.alternatives.some(a => a.groups.reduce((n, g) => n + g.circuits.length, 0) > 24)) {
    return { refused: "Each option may place at most 24 circuits." };
  }
  try {
    const alternatives = spec.alternatives.map(a => screen(model, nec, spec, a));
    const ranked = alternatives.flatMap(a => a.total ? [{ id: a.id, minor: a.total.minor }] : []);
    ranked.sort((a, b) => a.minor - b.minor);
    return {
      edition: nec.edition, rateSource: spec.rateSource, currency: spec.currency, alternatives,
      winner: ranked[0]?.id ?? null,
      basis: "Declared two-wire alternatives only. Check site conditions, path continuity, supports and all other loads separately.",
    };
  } catch (error) {
    if (error instanceof RangeError) return { refused: "Check the circuit voltage and load range." };
    if (error instanceof UnitError) return { refused: "Check the length and price range." };
    throw error;
  }
}

export const RACEWAY_COST_READ: PackReadDef = {
  id: "electrical.raceway_cost",
  label: "Compare installed raceway costs with conduit takeoff, conductor adjustment and voltage drop",
  run(model, request, scope) {
    if (!scope?.holdsAll("run_segment") || !scope.holdsAll("determination")) {
      return { refused: "Include run_segment and determination in reads.kinds for raceway alternatives." };
    }
    return compareRacewayCosts(model, request);
  },
};
