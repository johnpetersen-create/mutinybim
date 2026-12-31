// SPDX-License-Identifier: Apache-2.0
import { designMetricsOf, formScheduleSupport, type DesignMetricsListed, type FormScheduleDef, type FormTemplate } from "@permitzip/bim-kernel";

/**
 * Live design metrics (#2295) on a sheet: gross floor area by use and by
 * level, the floors left out and why, and element counts, read from the
 * model each time it prints through the same read as the editor's metrics
 * strip and `documents.designMetrics`. Cost is never on the sheet: cost
 * assumptions stay in the reader's session and are not written to the model.
 */

const SF_PER_M2 = 1 / (0.3048 * 0.3048);
const KINDS_SHOWN = 8;

const template: FormTemplate = {
  name: "Design metrics", title: "Design metrics", header: { columns: 1, fields: [] },
  notes: [
    { mark: "1", text: "Gross area: every standing floor its outline measures, with or without a use." },
    { mark: "2", text: "A floor with no use counts in the total and by level, not by use. A floor with no area is named, not counted as zero." },
    { mark: "3", text: "Existing: the part of the gross area that was there before the job." },
    { mark: "4", text: "No cost here: cost assumptions stay in the reader's session and are never stored." },
  ],
  body: { layout: "rows", columns: [
    { heading: "GROUP", value: "{group}", widthMm: 30, align: "left" },
    { heading: "ITEM", value: "{item}", widthMm: 46, align: "left" },
    { heading: "AREA (SF)", value: "{sf}", widthMm: 24, align: "right" },
    { heading: "AREA (M²)", value: "{m2}", widthMm: 24, align: "right" },
    { heading: "FLOORS / COUNT", value: "{count}", widthMm: 24, align: "right" },
    { heading: "NOTE", value: "{note}", widthMm: 80, align: "left" },
  ] },
};

const sfText = (m2: number): string => Math.round(m2 * SF_PER_M2).toLocaleString("en-US");
const m2Text = (m2: number): string => (Math.round(m2 * 10) / 10).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const few = (ids: readonly string[], count: number): string => (ids.length === 0 ? "" : count > 3 ? `${ids.slice(0, 3).join(", ")} +${count - 3} more` : ids.join(", "));

export const DESIGN_METRICS_FORM: FormScheduleDef = {
  kind: "architecture.design_metrics", label: template.name, template,
  readOnlyHint: "Draw, move or tag floors (their use value) to change the metrics.",
  evaluate(model, def) {
    let d: ReturnType<typeof designMetricsOf>;
    try {
      d = designMetricsOf(model.elements);
    } catch (err) {
      return formScheduleSupport.empty(def, "DESIGN METRICS", err instanceof Error ? err.message : String(err));
    }
    type Row = { ids: readonly string[]; value: (path: string) => string };
    const rows: Row[] = [];
    const row = (cells: Readonly<Record<string, string>>, ids: readonly string[] = []): void => {
      rows.push({ ids, value: (k) => cells[k] ?? "" });
    };
    const g = d.grossArea;
    row({ group: "Gross area", item: "Total", sf: sfText(g.total.value), m2: m2Text(g.total.value), count: String(g.floors) });
    const listed = (group: string, item: string, l: DesignMetricsListed, area: boolean): void => {
      if (l.count === 0) return;
      row({ group, item, sf: area ? sfText(l.area.value) : "-", m2: area ? m2Text(l.area.value) : "-", count: String(l.count), note: few(l.elementIds, l.count) }, l.elementIds);
    };
    listed("Gross area", "Existing, in the total", g.existing, true);
    for (const u of g.byUse) row({ group: "By use", item: u.use, sf: sfText(u.area.value), m2: m2Text(u.area.value), count: String(u.floors) });
    listed("By use", `No use (${d.occupancyKey})`, g.untagged, true);
    for (const l of g.byLevel) row({ group: "By level", item: l.level ?? (l.levelId ? `${l.levelId} (level gone)` : "On no level"), sf: sfText(l.area.value), m2: m2Text(l.area.value), count: String(l.floors) });
    listed("Left out", "No area from outline", d.notMeasured, false);
    listed("Left out", "Demolished in a phase", d.demolished, true);
    const kinds = Object.entries(d.counts.byKind).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    for (const [kind, n] of kinds.slice(0, KINDS_SHOWN)) row({ group: "Elements", item: kind.replace(/_/g, " "), count: n.toLocaleString("en-US") });
    if (kinds.length > KINDS_SHOWN) row({ group: "Elements", item: `${kinds.length - KINDS_SHOWN} other kinds`, count: kinds.slice(KINDS_SHOWN).reduce((a, [, n]) => a + n, 0).toLocaleString("en-US") });
    const form = formScheduleSupport.listForm(model, def, rows);
    const notes = [g.untagged, d.notMeasured, d.demolished].filter((l) => l.count > 0).map((l) => l.message);
    return {
      ...form,
      title: `${form.title} — ${sfText(g.total.value)} SF gross, ${d.counts.total.toLocaleString("en-US")} elements`,
      footer: notes.length ? `Check: ${notes.join(" ")}` : "Every floor has a use and an area.",
    };
  },
};
