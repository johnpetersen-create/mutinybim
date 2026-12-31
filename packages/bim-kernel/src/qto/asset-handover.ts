// SPDX-License-Identifier: Apache-2.0
import { csvList } from "../csv-cells";
import type { AssetRegister, AssetRegisterRow } from "./asset-register";
import { ASSET_FIELD_WORDS, type AssetBasis, type AssetRegisterField, type AssetValue } from "./asset-values";

/**
 * The asset register as a handover workbook (#2263): the same rows
 * `assetRegister` reads, laid out in COBie-shaped sheets (Type, Component,
 * System, Job) with a Contents sheet first and a Gaps sheet last. Column
 * names follow COBie 2.4 where a column means the same thing. It is not a
 * full or validated COBie file: no Contact, Facility, Floor or Space sheets,
 * and no COBie picklists.
 *
 * Nothing is guessed. A value the model doesn't hold is written MISSING,
 * never left blank, and the Gaps sheet lists each one with its asset. A type
 * value that differs between units of the type is written VARIES BY UNIT on
 * the Type sheet; each unit's own value is on the Component sheet.
 *
 * This only lays out cells. A writer turns the sheets into a file: the CLI's
 * `export asset-register` writes them as an .xlsx workbook.
 */

/** A cell: text, or a number a spreadsheet can add up. */
export type AssetHandoverCell = string | number;

export interface AssetHandoverSheet {
  /** The sheet's tab name. */
  readonly name: string;
  readonly columns: readonly string[];
  /** One list of cells per row, in `columns` order. */
  readonly rows: readonly (readonly AssetHandoverCell[])[];
}

export interface AssetHandoverWorkbook {
  /** What the cells follow: COBie 2.4 sheet and column names, a subset. */
  readonly profile: "cobie-2.4-shaped";
  /** Contents, Type, Component, System, Job, Gaps, in that order. */
  readonly sheets: readonly AssetHandoverSheet[];
  /** Rows per sheet, by sheet name (Contents left out). */
  readonly counts: Readonly<Record<string, number>>;
}

/** What a value the model doesn't hold is written as. */
export const ASSET_HANDOVER_MISSING = "MISSING";
/** What a type value is written as when units of the type differ. */
export const ASSET_HANDOVER_VARIES = "VARIES BY UNIT";
/** The longest text a cell holds: a spreadsheet's limit. A system with more assets continues on the next row. */
export const ASSET_HANDOVER_CELL_MAX = 32_767;

const BASIS_WORDS: Readonly<Record<AssetBasis, string>> = { type: "from type", instance: "from unit", inferred: "found in model", missing: "missing" };

const text = <T>(v: AssetValue<T>, show: (value: T) => AssetHandoverCell): AssetHandoverCell =>
  v.value === null ? ASSET_HANDOVER_MISSING : show(v.value);

/**
 * A workbook name for each key, so other sheets can point to one row: the
 * shown name when no other key shares it, otherwise the name with its key
 * after it ("AHU-1 (ahu-2)"), numbered if that is still taken.
 */
function uniqueNames(items: readonly { readonly key: string; readonly name: string }[]): ReadonlyMap<string, string> {
  const keysByName = new Map<string, Set<string>>();
  for (const { key, name } of items) {
    const keys = keysByName.get(name);
    if (keys) keys.add(key);
    else keysByName.set(name, new Set([key]));
  }
  const taken = new Set(keysByName.keys());
  const out = new Map<string, string>();
  for (const { key, name } of items) {
    if (out.has(key)) continue;
    if ((keysByName.get(name) as Set<string>).size === 1) { out.set(key, name); continue; }
    let pick = `${name} (${key})`;
    for (let n = 2; taken.has(pick); n++) pick = `${name} (${key}) #${n}`;
    taken.add(pick);
    out.set(key, pick);
  }
  return out;
}

/** Names (at least one) joined into cells no longer than a spreadsheet holds, every name kept. */
function boundedLists(names: readonly string[]): string[] {
  const cells: string[] = [];
  // Bound the plain list in one pass. Tagged lists can grow when encoded, so
  // check the actual text and divide only at whole member boundaries.
  const append = (chunk: readonly string[]): void => {
    const cell = csvList(chunk, ",");
    if (cell.length <= ASSET_HANDOVER_CELL_MAX) { cells.push(cell); return; }
    if (chunk.length === 1) throw new Error("A component name exceeds the workbook cell limit.");
    const mid = Math.floor(chunk.length / 2);
    append(chunk.slice(0, mid));
    append(chunk.slice(mid));
  };
  let start = 0, length = 0;
  for (const [i, name] of names.entries()) {
    if (i > start && length + 2 + name.length > ASSET_HANDOVER_CELL_MAX) {
      append(names.slice(start, i));
      start = i;
      length = 0;
    }
    length += (i > start ? 2 : 0) + name.length;
  }
  if (start < names.length) append(names.slice(start));
  return cells;
}

const spaceWords = (row: AssetRegisterRow) => text(row.space, (s) => [s.number ?? "", s.name].filter((w) => w.trim() !== "").join(" "));

/** The basis of each value a unit holds, in words: "Level from unit; Space found in model; ...". */
function basisWords(row: AssetRegisterRow): string {
  const fields: readonly [string, AssetValue<unknown>][] = [
    ["Level", row.level], ["Space", row.space], ["System", row.system], ["Manufacturer", row.manufacturer], ["ModelNumber", row.model],
    ["WarrantyDurationParts", row.warrantyYears], ["WarrantyStartDate", row.warrantyStart], ["WarrantyEndDate", row.warrantyEnd], ["ExpectedLife", row.expectedLifeYears], ["Jobs", row.maintenance],
  ];
  return fields.filter(([, v]) => v.basis !== "missing").map(([name, v]) => `${name} ${BASIS_WORDS[v.basis]}`).join("; ");
}

/** One type's value from its units: the value when every unit agrees, MISSING when none holds it, VARIES BY UNIT otherwise. */
function agreed(rows: readonly AssetRegisterRow[], read: (row: AssetRegisterRow) => AssetHandoverCell | null): AssetHandoverCell {
  const values = new Set(rows.map(read));
  return values.size === 1 ? ([...values][0] ?? ASSET_HANDOVER_MISSING) : ASSET_HANDOVER_VARIES;
}

const FIELD_COLUMN: Readonly<Record<AssetRegisterField, string>> = {
  level: "Level", space: "Space", system: "System", manufacturer: "Manufacturer", model: "ModelNumber",
  warrantyEnd: "WarrantyEndDate", expectedLifeYears: "ExpectedLife", maintenance: "Jobs",
};

/** The workbook's sheets, read from a register. Same register, same cells, in the same order. */
export function assetHandoverWorkbook(register: AssetRegister): AssetHandoverWorkbook {
  const { rows } = register;
  const byType = new Map<string, AssetRegisterRow[]>();
  for (const row of rows) {
    const units = byType.get(row.type.id);
    if (units) units.push(row);
    else byType.set(row.type.id, [row]);
  }
  const types = [...byType.values()].sort((a, b) => {
    const [x, y] = [(a[0] as AssetRegisterRow).type, (b[0] as AssetRegisterRow).type];
    return x.label.localeCompare(y.label) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
  });
  // Names other sheets point to: two types, or two assets, never share one.
  const typeNames = uniqueNames(types.map((units) => ({ key: (units[0] as AssetRegisterRow).type.id, name: (units[0] as AssetRegisterRow).type.label })));
  const typeName = (row: AssetRegisterRow) => typeNames.get(row.type.id) as string;
  const assetNames = uniqueNames(rows.map((r) => ({ key: r.assetId, name: r.mark ?? r.assetId })));
  const nameOf = (row: AssetRegisterRow) => assetNames.get(row.assetId) as string;

  const type: AssetHandoverSheet = {
    name: "Type",
    columns: ["Name", "Category", "Manufacturer", "ModelNumber", "WarrantyDurationParts", "WarrantyDurationUnit", "ExpectedLife", "DurationUnit", "ComponentCount", "ExtIdentifier"],
    rows: types.map((units) => {
      const first = units[0] as AssetRegisterRow;
      return [
        typeName(first), first.type.category,
        agreed(units, (r) => r.manufacturer.value),
        agreed(units, (r) => r.model.value),
        agreed(units, (r) => r.warrantyYears.value), "year",
        agreed(units, (r) => r.expectedLifeYears.value), "year",
        units.length, first.type.id,
      ];
    }),
  };

  const systems = new Map<string, { name: string; via: string; complete?: boolean; members: Set<string> }>();
  for (const r of rows) {
    for (const s of r.system.value ?? []) {
      let entry = systems.get(s.id);
      if (!entry) systems.set(s.id, entry = { name: s.name, via: s.via, ...(s.complete === undefined ? {} : { complete: s.complete }), members: new Set() });
      entry.members.add(nameOf(r));
    }
  }
  const systemNames = uniqueNames([...systems].map(([key, s]) => ({ key, name: s.name })));
  const systemWords = (row: AssetRegisterRow) => text(row.system, (list) => csvList(list.map((s) => systemNames.get(s.id) ?? s.name)));

  const component: AssetHandoverSheet = {
    name: "Component",
    columns: ["Name", "TypeName", "Space", "Level", "System", "Manufacturer", "ModelNumber", "WarrantyStartDate", "WarrantyEndDate", "ExpectedLife", "ExtIdentifier", "Missing", "Basis", "WarrantyDurationParts"],
    rows: rows.map((r) => [
      nameOf(r), typeName(r), spaceWords(r), text(r.level, (l) => l.name), systemWords(r),
      text(r.manufacturer, (v) => v), text(r.model, (v) => v), text(r.warrantyStart, (v) => v), text(r.warrantyEnd, (v) => v),
      text(r.expectedLifeYears, (v) => v), r.assetId,
      r.missing.map((f) => FIELD_COLUMN[f]).join(", "), basisWords(r), text(r.warrantyYears, (v) => v),
    ]),
  };

  const system: AssetHandoverSheet = {
    name: "System",
    columns: ["Name", "Category", "ComponentNames", "ExtIdentifier"],
    rows: [...systems.entries()].sort(([, a], [, b]) => a.name.localeCompare(b.name)).flatMap(([id, s]) => {
      const category = s.via === "run" ? "Connected run" : s.complete === false ? "Power supply (chain stops early)" : "Power supply";
      return boundedLists([...s.members]).map((members) => [systemNames.get(id) ?? s.name, category, members, id]);
    }),
  };

  const job: AssetHandoverSheet = {
    name: "Job",
    columns: ["Name", "TypeName", "Frequency", "FrequencyUnit", "Reference", "ExtIdentifier"],
    rows: types.flatMap((units) => {
      const first = units[0] as AssetRegisterRow;
      const seen = new Set<string>();
      return units.flatMap((r) => r.maintenance.value ?? []).filter((t) => {
        const key = `${t.task}\u0000${t.intervalMonths}\u0000${t.reference ?? ""}`;
        return seen.has(key) ? false : (seen.add(key), true);
      }).map((t, i) => [t.task, typeName(first), t.intervalMonths, "month", t.reference ?? "", `${first.type.id}#${i + 1}`]);
    }),
  };

  const gaps: AssetHandoverSheet = {
    name: "Gaps",
    columns: ["Name", "ExtIdentifier", "Field", "Why"],
    rows: [
      ...rows.flatMap((r) => r.missing.map((f) => {
        const why = (r[f] as AssetValue<unknown>).problem;
        return [nameOf(r), r.assetId, FIELD_COLUMN[f], why ?? `the model holds no ${ASSET_FIELD_WORDS[f]}`];
      })),
      ...register.problems.map((p) => [p.elementId, p.elementId, "", p.message]),
      ...register.notPlaced.map((id) => [id, id, "", "not placed yet, so not in the register"]),
    ],
  };

  const procurementSheet: AssetHandoverSheet | null = register.procurement
    ? {
        name: "Procurement",
        columns: [
          "Name",
          "TypeName",
          "SelectionState",
          "LeadTimeWeeks",
          "LeadTimeSource",
          "LongLead",
          "CutSheet",
          "SubmittalCount",
          "EarliestNeedStage",
          "NeedDate",
          "OrderByDate",
          "FloatDays",
          "Urgency",
          "ExtIdentifier",
        ],
        rows: rows.map((r) => {
          const p = r.procurement;
          return [
            nameOf(r),
            typeName(r),
            p?.selectionState ?? ASSET_HANDOVER_MISSING,
            p?.leadTimeWeeks ?? ASSET_HANDOVER_MISSING,
            p?.leadTimeSource ?? ASSET_HANDOVER_MISSING,
            p ? (p.longLead ? "yes" : "no") : ASSET_HANDOVER_MISSING,
            p?.cutSheet ?? ASSET_HANDOVER_MISSING,
            p?.submittalCount ?? 0,
            p?.earliestNeedStage ?? ASSET_HANDOVER_MISSING,
            p?.needDate ?? ASSET_HANDOVER_MISSING,
            p?.orderByDate ?? ASSET_HANDOVER_MISSING,
            p?.floatDays ?? ASSET_HANDOVER_MISSING,
            p?.urgency ?? ASSET_HANDOVER_MISSING,
            r.assetId,
          ];
        }),
      }
    : null;

  const data = procurementSheet ? [type, component, system, job, gaps, procurementSheet] : [type, component, system, job, gaps];
  const counts = Object.fromEntries(data.map((s) => [s.name, s.rows.length]));
  const contents: AssetHandoverSheet = {
    name: "Contents",
    columns: ["Sheet", "Rows", "What it holds"],
    rows: [
      ["Type", type.rows.length, "One row per part type in the register: product, warranty length and expected life."],
      ["Component", component.rows.length, "One row per placed asset: where it is, its systems, warranty dates and length in years, and where each value came from."],
      ["System", system.rows.length, "Each connected run system and power supply chain, with its assets; one with more assets than a cell holds continues on the next row."],
      ["Job", job.rows.length, "Each part type's maintenance tasks and how often, in months."],
      ["Gaps", gaps.rows.length, `Each value the model doesn't hold (written ${ASSET_HANDOVER_MISSING}), each part that couldn't be read, and each part not placed yet.`],
      ...(procurementSheet ? [["Procurement", procurementSheet.rows.length, "Procurement status from the bill of materials and long-lead timeline: selection state, lead time, cut sheet, submittals, need stage, order-by date and urgency."]] : []),
      ["Note", "", "ComponentNames uses commas and System uses semicolons. The prefix json-list: indicates a JSON array of names that need escaping."],
      ...register.summary.map((line) => ["Summary", "", line]),
      ["Note", "", "Sheet and column names follow COBie 2.4 where they mean the same. This is a subset, not a validated COBie file."],
    ],
  };
  return { profile: "cobie-2.4-shaped", sheets: [contents, ...data], counts };
}
