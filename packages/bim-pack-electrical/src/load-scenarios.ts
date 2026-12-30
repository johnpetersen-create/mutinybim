// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { ModelState } from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { ElectricalLoadEngine, phaseAmps, vaPerAmp } from "./connections/engine";
import { distributionEquipment } from "./connections/panel";
import { CONNECTED_LOAD_ONLY } from "./connections/rules";
import { distributionOf, hotConductors, PHASE_NAMES } from "./connections/systems";

/**
 * Declared simultaneous-load scenarios on one panel (#2323): each scenario
 * names the circuits that run together, the share of their connected load
 * that runs at once (its coincidence), an optional extra starting load and
 * where those assumptions come from. Each is totalled on its own, in VA and
 * as an equivalent line current at the panel's voltage, and the largest is
 * named. The assumptions are the caller's: nothing is looked up, no rating
 * is chosen and no on-site source is subtracted.
 *
 * Shared by the `electrical.loads` read (its `scenarios` option) and the
 * `electrical.load_scenarios` calculation block, so a sheet and a script
 * print the same totals.
 */

export const LOAD_SCENARIO_LIMITS = { scenarios: 6, circuits: 84 } as const;

/** Records a scenario total needs whole: a partial inventory would give a wrong sum. */
export const LOAD_SCENARIO_KINDS = ["part", "part_type", "service_link", "service_catalog", "organization", "load_point"] as const;

export const loadScenarioSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    circuits: z.array(z.string().trim().min(1).max(200)).min(1).max(LOAD_SCENARIO_LIMITS.circuits).describe("Circuits running at the same time, by id or name (\"H1-13\")."),
    coincidence: z.number().min(0).max(1).describe("The declared share of their connected load that runs at once, 0 to 1."),
    inrush_va: z.number().min(0).max(1e8).optional().describe("Declared extra starting load added on top, VA; absent: none declared."),
    basis: z.string().trim().min(1).max(500).describe("Where the assumptions come from (a reviewed schedule, an engineer's note)."),
  })
  .strict();

export const loadScenariosSchema = z
  .array(loadScenarioSchema)
  .min(1)
  .max(LOAD_SCENARIO_LIMITS.scenarios)
  .describe("Declared simultaneous-load scenarios to total on this panel's circuits: [{ name, circuits, coincidence, inrush_va?, basis }]. Totals of declared assumptions, not a code demand calculation.");

export type LoadScenario = z.infer<typeof loadScenarioSchema>;

export interface LoadScenarioPhaseTotal {
  readonly phase: "A" | "B" | "C";
  /** Connected VA on this phase across the scenario's named circuits. */
  readonly connectedVa: number;
  /** Coincident circuit VA on this phase (connectedVa x coincidence); excludes any unassigned starting load (inrushVa). */
  readonly simultaneousVa: number;
  /** Equivalent amps from the VA allocated to this phase, excluding unassigned starting load. Not a conductor current or rating. */
  readonly simultaneousA: number;
}

export interface LoadScenarioRow {
  readonly name: string;
  readonly basis: string;
  /** The circuits found, with each one's connected load (VA). */
  readonly circuits: readonly { readonly linkId: string; readonly name: string; readonly connectedVa: number }[];
  /** Connected VA of the circuits that were found; a subtotal when the row is unresolved. */
  readonly knownConnectedVa: number;
  /** Connected VA of every circuit named; null when the row is unresolved. */
  readonly connectedVa: number | null;
  readonly coincidence: number;
  /** The declared starting load; null when none was declared. */
  readonly inrushVa: number | null;
  /** connected x coincidence + starting load; null when unresolved. */
  readonly simultaneousVa: number | null;
  /** The equivalent line current at the panel's voltage; null when unresolved. */
  readonly simultaneousA: number | null;
  /** Per-phase totals from each named circuit's panel phase assignments at coincidence (excludes unassigned inrushVa); null when unresolved. */
  readonly perPhase: readonly LoadScenarioPhaseTotal[] | null;
  /** Why the row has no total, one line each; empty when it has one. */
  readonly unresolved: readonly string[];
}

export interface LoadScenarioAnswer {
  readonly purpose: "declared_assumptions";
  readonly panel: string;
  readonly panelId: string;
  readonly system: string;
  readonly rows: readonly LoadScenarioRow[];
  /** The scenario with the largest total; null when any row is unresolved or the top is tied. */
  readonly largest: string | null;
  /** Every scenario at the largest total (more than one when tied); empty when any row is unresolved. */
  readonly largestCandidates: readonly string[];
  readonly notes: readonly string[];
}

export const LOAD_SCENARIO_NOTES: readonly string[] = [
  "Totals of declared assumptions, not a code demand calculation: review them before relying on them.",
  "The scenario total is an equivalent line current, not a phase current or a rating. Phase amps are equivalents from allocated VA, not conductor currents.",
  "Per-phase totals reflect each named circuit's panel phase assignments at the scenario's coincidence and exclude any declared starting load (inrush_va), which is not assigned to a phase.",
  "No service, feeder or breaker rating is chosen, and on-site sources are not subtracted from any total.",
];

const round1 = (v: number) => Math.round(v * 10) / 10;

/** The partial-read refusal, or null when every record a total needs is in the read. */
export function loadScenarioScopeProblem(scope: PackReadScope | undefined): string | null {
  if (!scope) return null;
  const missing = LOAD_SCENARIO_KINDS.filter((kind) => !scope.holdsAll(kind));
  if (missing.length === 0) return null;
  return `For a scenario, read all ${LOAD_SCENARIO_KINDS.map((k) => `"${k}"`).join(", ")} records (missing: ${missing.join(", ")}). These loads cannot be totaled from a partial inventory.`;
}

/** A panel by exact id, else by name (any case); refused when the name is ambiguous or names nothing. */
export function scenarioPanelId(model: Pick<ModelState, "elements">, key: string, purpose = "the scenario"): { readonly id: string } | { readonly refused: string } {
  const k = key.trim();
  const equipment = distributionEquipment(model.elements);
  const direct = equipment.find((d) => d.id === k);
  if (direct) return { id: direct.id };
  const named = equipment.filter((d) => d.name.trim().toLowerCase() === k.toLowerCase());
  if (named.length > 1) return { refused: `More than one distribution item is named "${k}" (${named.map((d) => d.id).join(", ")}). Give its exact id for ${purpose}.` };
  if (named[0]) return { id: named[0].id };
  return { refused: `No panel "${k}". Distribution equipment here: ${equipment.map((d) => d.name).join(", ") || "none yet"}.` };
}

/**
 * Each declared scenario on its own. A circuit that is missing, named twice,
 * ambiguous by name, still lacking load evidence, serving something with no
 * load to count, or with members the panel can't serve leaves its scenario
 * unresolved (null total, with the reason): no partial total that looks
 * complete.
 */
export function loadScenarios(model: ModelState, panelId: string, scenarios: readonly LoadScenario[]): LoadScenarioAnswer | { readonly refused: string } {
  const names = scenarios.map((s) => s.name.trim().toLowerCase());
  const repeated = names.find((n, i) => names.indexOf(n) !== i);
  if (repeated !== undefined) return { refused: `Give each scenario its own name: "${scenarios[names.lastIndexOf(repeated)]?.name}" is used twice.` };
  const part = model.elements[panelId];
  const info = part?.kind === "part" ? distributionOf(model.elements, part) : null;
  if (!info) return { refused: `${panelId} has no voltage system to total scenarios in.` };
  const report = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY).report(model, panelId);
  if (!report) return { refused: `${info.name} has no load report.` };
  const per = vaPerAmp(info.system);
  const hots = hotConductors(info.system);
  const rows = scenarios.map((s): LoadScenarioRow => {
    const circuits: { linkId: string; name: string; connectedVa: number }[] = [];
    const unresolved: string[] = [];
    let known = 0;
    const phaseConnected: [number, number, number] = [0, 0, 0];
    for (const raw of s.circuits) {
      const key = raw.trim();
      const direct = report.links.find((l) => l.linkId === key);
      const matches = direct ? [direct] : report.links.filter((l) => l.name.trim().toLowerCase() === key.toLowerCase());
      if (matches.length > 1) {
        unresolved.push(`More than one circuit on ${report.name} is named "${key}" (${matches.map((l) => l.linkId).join(", ")}). Use the exact circuit ids.`);
        continue;
      }
      const link = matches[0];
      if (!link) {
        unresolved.push(`No circuit "${key}" on ${report.name}.`);
        continue;
      }
      if (circuits.some((c) => c.linkId === link.linkId)) {
        unresolved.push(`${link.name} is listed twice.`);
        continue;
      }
      const why: string[] = [];
      // Inventory.unloaded also counts documented zeros (e.g. a passive track).
      // Only the engine's evidence check distinguishes them from missing loads.
      if (link.incomplete) why.push(`${link.name} has no load to count for a member or a downstream feeder with missing evidence.`);
      if (link.refusals.length > 0) why.push(`${link.name} has members this panel can't serve.`);
      if (!Number.isFinite(link.inventory.va) || link.inventory.va < 0) why.push(`${link.name} has an unreadable connected load.`);
      unresolved.push(...why);
      if (Number.isFinite(link.inventory.va) && link.inventory.va >= 0) {
        // The panel total must not depend on how loads are divided among circuits.
        known += link.inventory.va;
        for (let p = 0; p < hots; p += 1) phaseConnected[p] = (phaseConnected[p] ?? 0) + (link.inventory.perPhase[p] ?? 0);
        circuits.push({ linkId: link.linkId, name: link.name, connectedVa: round1(link.inventory.va) });
      }
    }
    const inrushVa = s.inrush_va ?? null;
    const exact = known * s.coincidence + (inrushVa ?? 0);
    if (!Number.isFinite(exact) || !Number.isFinite(per) || per <= 0) unresolved.push(`${report.name} needs a valid voltage and a finite load to total.`);
    const rawPerPhase: LoadScenarioPhaseTotal[] = [];
    for (let p = 0; p < hots; p += 1) {
      const conn = phaseConnected[p] ?? 0;
      const simVa = conn * s.coincidence;
      const simA = phaseAmps(simVa, info.system);
      if (!Number.isFinite(conn) || !Number.isFinite(simVa) || !Number.isFinite(simA)) {
        unresolved.push(`${report.name} needs a valid voltage and a finite per-phase load to total.`);
      } else {
        rawPerPhase.push({
          phase: PHASE_NAMES[p] ?? "A",
          connectedVa: round1(conn),
          simultaneousVa: round1(simVa),
          simultaneousA: round1(simA),
        });
      }
    }
    const ok = unresolved.length === 0;
    return {
      name: s.name, basis: s.basis, circuits,
      knownConnectedVa: round1(known), connectedVa: ok ? round1(known) : null,
      coincidence: s.coincidence, inrushVa,
      simultaneousVa: ok ? round1(exact) : null, simultaneousA: ok ? round1(exact / per) : null,
      perPhase: ok ? rawPerPhase : null,
      unresolved,
    };
  });
  const resolved = rows.every((r) => r.simultaneousVa !== null);
  const peak = resolved ? Math.max(...rows.map((r) => r.simultaneousVa as number)) : null;
  const largestCandidates = peak === null ? [] : rows.filter((r) => r.simultaneousVa === peak).map((r) => r.name);
  return {
    purpose: "declared_assumptions",
    panel: report.name,
    panelId: report.nodeId,
    system: report.system,
    rows,
    largest: largestCandidates.length === 1 ? (largestCandidates[0] ?? null) : null,
    largestCandidates,
    notes: [
      ...LOAD_SCENARIO_NOTES,
      ...(!resolved ? ["At least one scenario is unresolved, so no scenario is named the largest."] : largestCandidates.length > 1 ? [`${largestCandidates.join(" and ")} tie at ${peak} VA, so none is named the largest.`] : []),
    ],
  };
}
