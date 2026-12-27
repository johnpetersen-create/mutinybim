import { measure, type Measure } from "@permitzip/bim-units";

type AreaContributor = { readonly elementId: string; readonly grossM2: number; readonly netM2: number };
/** Planning assumptions belong to this working handoff, not to measured geometry or an order. */
export interface HandoffAllowanceInput {
  readonly modelKey: string;
  readonly expectedGross: Measure;
  readonly expectedNet: Measure;
  readonly expectedContributors: readonly AreaContributor[];
  readonly waste: Measure;
  readonly packageArea?: Measure;
}

interface AreaRow {
  readonly key: string;
  readonly group: string;
  readonly label: string;
  readonly size: string | null;
  readonly stageId: string | null;
  readonly typeId: string | null;
  readonly measure: string;
  readonly kind: string;
  readonly unit: string;
  readonly value: number;
  readonly contributors: readonly { readonly elementId: string; readonly value: number }[];
}

export interface HandoffAreaBasis {
  readonly modelKey: string;
  readonly grossKey: string;
  readonly label: string;
  readonly size: string | null;
  readonly stageId: string | null;
  readonly typeId: string | null;
  readonly gross: Measure;
  readonly net: Measure;
  readonly openingsDeduction: Measure;
  readonly contributors: readonly AreaContributor[];
}

const area = (m2: number): Measure => measure("area", m2, "m2");
const areaIdentity = (row: AreaRow) => JSON.stringify([row.group, row.size, row.stageId, row.typeId]);

/** Pair only same-scope native face-area rows with identical evidence. */
export function handoffAreaBases(rows: readonly AreaRow[]): readonly HandoffAreaBasis[] {
  const grossByScope = new Map<string, AreaRow>();
  for (const row of rows) if (row.measure === "qto.area_gross" && row.kind === "area" && row.unit === "m2" && Number.isFinite(row.value) && row.value > 0) {
    grossByScope.set(areaIdentity(row), row);
  }
  const result: HandoffAreaBasis[] = [];
  for (const row of rows) {
    if (row.measure !== "qto.area_net" || row.kind !== "area" || row.unit !== "m2" || !Number.isFinite(row.value) || row.value <= 0) continue;
    const gross = grossByScope.get(areaIdentity(row));
    if (!gross || !row.contributors.length || gross.contributors.length !== row.contributors.length) continue;
    // Removing an opening can leave incremental net totals just above gross. Preserve both measured rows.
    const deduction = gross.value - row.value;
    if (deduction < -Math.max(gross.value, row.value) * 1e-12) continue;
    const grossContributors = new Map(gross.contributors.map((entry) => [entry.elementId, entry.value]));
    const netContributors = new Map(row.contributors.map((entry) => [entry.elementId, entry.value]));
    if (grossContributors.size !== gross.contributors.length || netContributors.size !== row.contributors.length) continue;
    const contributors: AreaContributor[] = [];
    for (const [elementId, netM2] of netContributors) {
      const grossM2 = grossContributors.get(elementId);
      if (grossM2 === undefined || !Number.isFinite(grossM2) || !Number.isFinite(netM2)) break;
      contributors.push({ elementId, grossM2, netM2 });
    }
    if (contributors.length !== netContributors.size) continue;
    contributors.sort((a, b) => a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0);
    result.push({ modelKey: row.key, grossKey: gross.key, label: row.label, size: row.size, stageId: row.stageId, typeId: row.typeId,
      gross: area(gross.value), net: area(row.value), openingsDeduction: area(Math.max(0, deduction)), contributors });
  }
  return result;
}

/**
 * Waste and full packages on one native gross/net face-area pair. The expected basis must match the current one
 * exactly, contributor by contributor, or the result is `not_checked`: assumptions reviewed against one set of walls
 * never carry over to another with the same totals.
 */
export function quantityAllowance(basis: HandoffAreaBasis | undefined, input: HandoffAllowanceInput) {
  const unchecked = (reason: "basis_changed" | "invalid_assumption") => ({ status: "not_checked" as const, modelKey: input.modelKey, reason });
  if (!basis || input.expectedGross?.kind !== "area" || input.expectedNet?.kind !== "area" ||
      input.expectedGross.value !== basis.gross.value || input.expectedNet.value !== basis.net.value ||
      input.expectedContributors?.length !== basis.contributors.length ||
      basis.contributors.some((got, i) => {
        const want = input.expectedContributors[i];
        return got.elementId !== want?.elementId || got.grossM2 !== want.grossM2 || got.netM2 !== want.netM2;
      })) return unchecked("basis_changed");
  const w = input.waste;
  const pack = input.packageArea;
  if (w?.kind !== "ratio" || !Number.isFinite(w.value) || w.value < 0 || w.value > 10 ||
      (pack !== undefined && (pack?.kind !== "area" || !Number.isFinite(pack.value) || pack.value <= 0))) return unchecked("invalid_assumption");
  const wasteArea = basis.net.value * w.value;
  const required = basis.net.value + wasteArea;
  if (!Number.isFinite(required)) return unchecked("invalid_assumption");
  let packaging: { readonly areaPerPackage: Measure; readonly packageCount: number; readonly orderArea: Measure; readonly packRounding: Measure } | undefined;
  if (pack) {
    const ratio = required / pack.value;
    const nearest = Math.round(ratio);
    const count = nearest > 0 && Math.abs(ratio - nearest) <= 4 * Number.EPSILON * Math.max(1, ratio) ? nearest : Math.ceil(ratio);
    const ordered = pack.value * count;
    if (!Number.isSafeInteger(count) || count === 0 || !Number.isFinite(ordered)) return unchecked("invalid_assumption");
    packaging = { areaPerPackage: area(pack.value), packageCount: count, orderArea: area(ordered), packRounding: area(Math.max(0, ordered - required)) };
  }
  return {
    status: "planned" as const, basis, waste: measure("ratio", w.value, "1"), wasteArea: area(wasteArea), requiredArea: area(required),
    ...(packaging ? { packaging } : {}),
  };
}
