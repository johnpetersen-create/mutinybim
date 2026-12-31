// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, formScheduleSupport, unitSystemOf, type FormScheduleDef, type FormTemplate, type ModelState } from "@permitzip/bim-kernel";
import { LUX_PER_FC, evaluateDaylightStudy, type DaylightRoomReasonCode } from "./daylight-study";

const template: FormTemplate = {
  name: "Daylight study",
  title: "DAYLIGHT STUDY",
  header: { columns: 1, fields: [] },
  body: {
    layout: "rows",
    columns: [
      { heading: "ROOM", value: "{room}", align: "left", widthMm: 52 },
      { heading: "AREA", value: "{area}", align: "right", widthMm: 18 },
      { heading: "MEAN DF", value: "{mean_df}", align: "right", widthMm: 17 },
      { heading: "MIN DF", value: "{min_df}", align: "right", widthMm: 17 },
      { heading: "MEAN", value: "{mean}", align: "right", widthMm: 18 },
      { heading: "GLAZING", value: "{glazing}", align: "center", widthMm: 20 },
      { heading: "STUDY", value: "{study}", align: "left", widthMm: 40 },
    ],
  },
  notes: [
    { mark: "1", text: "CIE overcast sky, electric light off, 30 in. (762 mm) workplane, 2 ft (610 mm) grid." },
    { mark: "2", text: "DF: indoor over unobstructed outdoor illuminance. A study, not a certification; no rating threshold." },
  ],
};

const REASON_WORDS: Readonly<Record<DaylightRoomReasonCode, string>> = {
  not_found: "not found",
  ambiguous: "ambiguous",
  not_a_room: "not a room",
  other_level: "other level",
  plenum: "plenum",
  no_outline: "no outline",
  covered_by_space: "studied as its space",
  no_workplane: "no workplane",
  no_glazing: "no glazing",
  open_to_sky: "open to sky",
  missing_glazing_transmittance: "missing glazing VLT",
  unreadable_roof_geometry: "unreadable roof",
};

const pct = (f: number | null) => (f === null ? "" : `${(f * 100).toFixed(2)}%`);

/**
 * The daylight study of one level's rooms, run again on every revision: a
 * window added, moved or deleted changes the rows. Stores only the level
 * binding and the column template.
 */
export const DAYLIGHT_STUDY_FORM: FormScheduleDef = {
  kind: "electrical.daylight_study",
  label: template.name,
  template,
  boundTo: "level",
  subjects: (model) => elementsOfKind(model.elements, "level").map(({ id, name }) => ({ id, name })),
  readOnlyHint: "Edit the windows, walls, roofs or rooms to change the study.",
  order: 60,
  evaluate(model, def) {
    const level = def.elementId ? model.elements[def.elementId] : undefined;
    if (level?.kind !== "level") return formScheduleSupport.empty(def, "DAYLIGHT STUDY", "Select a level for the study.");
    const study = evaluateDaylightStudy(model as ModelState, { level: level.id });
    const metric = unitSystemOf(model as ModelState) === "metric";
    const rows = study.rooms.map((r) => {
      const area = r.areaMm2 === null ? "" : metric ? `${(r.areaMm2 / 1e6).toFixed(1)} m²` : `${(r.areaMm2 / 92_903.04).toFixed(0)} sf`;
      const mean = r.meanLux === null ? "" : metric ? `${r.meanLux.toFixed(0)} lx` : `${(r.meanLux / LUX_PER_FC).toFixed(1)} fc`;
      const glazing = [
        r.glazedWallIds.length > 0 ? `${r.glazedWallIds.length} wall${r.glazedWallIds.length === 1 ? "" : "s"}` : "",
        r.roofLight ? "roof" : "",
        r.borrowedApertureCount > 0 ? "borrowed" : "",
      ].filter(Boolean).join(" + ") || "none";
      const cells: Readonly<Record<string, string>> = {
        room: [r.number, r.name].filter(Boolean).join(" "),
        area,
        mean_df: pct(r.meanDaylightFactor),
        min_df: pct(r.minDaylightFactor),
        mean,
        glazing,
        study: r.state === "checked" ? "checked" : `not checked: ${r.reasons.map((x) => REASON_WORDS[x.code]).join(", ")}`,
      };
      return { ids: r.roomId ? [r.roomId] : [], value: (key: string) => cells[key] ?? "" };
    });
    const form = formScheduleSupport.listForm(model, def, rows);
    return {
      ...form,
      title: `${form.title} — ${level.name}`,
      footer: `${study.summary.checked} checked, ${study.summary.notChecked} not checked.`,
    };
  },
};
