// SPDX-License-Identifier: Apache-2.0
import { SCHEDULE_FOOTER_NOTE_MAX_LENGTH } from "@permitzip/bim-kernel/schedules";
import { iaqFigure, OUTCOME_TEXT, type IaqContaminantResult, type IaqResult } from "./evaluate";
import { CONCENTRATION_LABEL } from "./units";

/** A printable table: the columns and rows `documents.staticTable` takes. */
export interface IaqTable {
  readonly name: string;
  readonly columns: readonly { readonly key: string; readonly label: string; readonly widthMm: number; readonly align?: "left" | "center" | "right" }[];
  readonly rows: readonly Readonly<Record<string, string>>[];
  readonly footerNotes: readonly string[];
}

export interface IaqTables {
  readonly system: IaqTable;
  readonly contaminants: IaqTable;
  readonly cleaners: IaqTable;
  readonly balance: IaqTable;
  readonly equivalence: IaqTable;
  /** Null when no edition of ASHRAE 62.1 was asked for. */
  readonly iaqProcedure: IaqTable | null;
}

const WHOLE = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const whole = (v: number | null | undefined): string => (v == null ? "NOT STATED" : WHOLE.format(v));
const conc = (v: number | null | undefined): string => (v == null ? "—" : iaqFigure(v));
const right = "right" as const;

const sentence = (text: string, cite: string): string => `${text}${text.endsWith(".") ? "" : "."} ${cite}.`;
/** A table's footer note holds 300 characters. A longer one goes on in the next, broken between words. */
const footer = (...notes: readonly string[]): string[] =>
  notes.flatMap((note) => {
    const lines: string[] = [];
    let line = "";
    for (const word of note.split(" ")) {
      if (line !== "" && line.length + 1 + word.length > SCHEDULE_FOOTER_NOTE_MAX_LENGTH) {
        lines.push(line);
        line = word;
      } else line = line === "" ? word : `${line} ${word}`;
    }
    return line === "" ? lines : [...lines, line];
  });

export function indoorAirQualityTables(r: IaqResult): IaqTables {
  const { system, equivalence: eq, iaqProcedure: iaqp } = r;
  const unit = (c: IaqContaminantResult): string => CONCENTRATION_LABEL[c.unit];
  const title = (name: string): string => `${name} - ${system.label}`;
  const counted = r.contaminants.filter((c) => c.equivalence !== null);
  const rising = counted.filter((c) => c.equivalence === "fails").length;
  const indicators = r.contaminants.filter((c) => c.equivalence === null);
  return {
    system: {
      name: title("IAQ ZONES AND AIRFLOWS"),
      columns: [
        { key: "zone", label: "ZONE", widthMm: 56 },
        { key: "people", label: "PEOPLE", widthMm: 18, align: right },
        { key: "area", label: "AREA FT²", widthMm: 20, align: right },
        { key: "supply", label: "SUPPLY CFM", widthMm: 22, align: right },
        { key: "exhaust", label: "EXHAUST CFM", widthMm: 24, align: right },
        { key: "ez", label: "EZ", widthMm: 14, align: right },
      ],
      rows: [
        ...system.zones.map((z) => ({ zone: z.name, people: whole(z.people), area: whole(z.areaFt2), supply: whole(z.supplyCfm), exhaust: whole(z.exhaustCfm), ez: iaqFigure(z.ez) })),
        { zone: "TOTAL", people: whole(system.zones.reduce((t, z) => t + z.people, 0)), area: whole(system.zones.reduce((t, z) => t + z.areaFt2, 0)), supply: whole(r.supplyCfm), exhaust: whole(r.exhaustCfm), ez: "" },
      ],
      footerNotes: [`Outdoor air: ${whole(eq.codeOutdoorAirCfm)} cfm by the 403.3 rates, ${whole(eq.proposedOutdoorAirCfm)} cfm proposed.`],
    },
    contaminants: {
      name: title("IAQ CONTAMINANT SOURCES"),
      columns: [
        { key: "name", label: "CONTAMINANT", widthMm: 38 },
        { key: "outdoor", label: "OUTDOORS", widthMm: 24, align: right },
        { key: "outdoorSource", label: "OUTDOOR LEVEL FROM", widthMm: 62 },
        { key: "emission", label: "GIVEN OFF INDOORS", widthMm: 48 },
        { key: "emissionSource", label: "RATE FROM", widthMm: 62 },
      ],
      rows: r.contaminants.map((c) => ({ name: c.name, outdoor: c.outdoor === null ? "NOT STATED" : `${iaqFigure(c.outdoor)} ${unit(c)}`, outdoorSource: c.outdoorSource ?? "—", emission: c.emissionText, emissionSource: c.emissionSource ?? "—" })),
      footerNotes: [],
    },
    cleaners: {
      name: title("AIR CLEANER TEST DATA"),
      columns: [
        { key: "cleaner", label: "CLEANER", widthMm: 40 },
        { key: "position", label: "AIR IT CLEANS", widthMm: 28 },
        { key: "contaminant", label: "CONTAMINANT", widthMm: 34 },
        { key: "claimed", label: "STATED", widthMm: 34 },
        { key: "credited", label: "CREDITED", widthMm: 40 },
        { key: "test", label: "TEST AND CONDITIONS", widthMm: 52 },
        { key: "source", label: "SOURCE", widthMm: 46 },
      ],
      rows: r.cleaners.map(({ contaminantId: _id, ...line }) => ({ ...line })),
      footerNotes: r.cleaners.length > 0 ? ["A cleaner is credited only for a contaminant it was tested on. The lower of the new and end-of-life values is used."] : ["No air cleaners."],
    },
    balance: {
      name: title("IAQ MASS BALANCE"),
      columns: [
        { key: "contaminant", label: "CONTAMINANT", widthMm: 38 },
        { key: "unit", label: "UNIT", widthMm: 16 },
        { key: "zone", label: "ZONE", widthMm: 50 },
        { key: "code", label: "AT 403.3 RATE, NO CLEANING", widthMm: 38, align: right },
        { key: "supply", label: "PROPOSED SUPPLY AIR", widthMm: 30, align: right },
        { key: "proposed", label: "PROPOSED ZONE", widthMm: 28, align: right },
        { key: "return", label: "PROPOSED RETURN AIR", widthMm: 30, align: right },
      ],
      rows: r.contaminants.flatMap((c) => system.zones.map((z, i) => ({
        contaminant: c.name,
        unit: unit(c),
        zone: z.name,
        code: conc(c.atCodeRate?.zones[i]?.value),
        supply: conc(c.atProposed?.supply),
        proposed: conc(c.atProposed?.zones[i]?.value),
        return: conc(c.atProposed?.return),
      }))),
      footerNotes: footer(r.notes[2] ?? ""),
    },
    equivalence: {
      name: title("TEST 1: EQUIVALENCE TO THE 403.3 RATE"),
      columns: [
        { key: "contaminant", label: "CONTAMINANT", widthMm: 38 },
        { key: "unit", label: "UNIT", widthMm: 16 },
        { key: "code", label: "HIGHEST AT 403.3 RATE", widthMm: 34, align: right },
        { key: "proposed", label: "HIGHEST PROPOSED", widthMm: 32, align: right },
        { key: "zone", label: "IN ZONE", widthMm: 46 },
        { key: "least", label: "LEAST OA CFM", widthMm: 30, align: right },
        { key: "result", label: "RESULT", widthMm: 66 },
      ],
      rows: [...counted, ...indicators].map((c) => ({
        contaminant: c.name,
        unit: unit(c),
        code: conc(c.atCodeRate?.peak),
        proposed: conc(c.atProposed?.peak),
        zone: c.atProposed?.peakZone ?? "—",
        least: c.lowestOutdoorAirCfm === null ? (c.atCodeRate && c.missing.length === 0 ? "None passes" : "—") : c.lowestOutdoorAirCfm < 1e-6 ? "None set" : WHOLE.format(Math.ceil(c.lowestOutdoorAirCfm - 1e-6)),
        result: c.equivalence === null ? "Indicator, not counted" : c.equivalence === "cannot_show" && c.missing.length > 0 ? `${OUTCOME_TEXT.cannot_show}: missing ${c.missing.join("; ")}` : OUTCOME_TEXT[c.equivalence],
      })),
      footerNotes: footer(
        sentence(eq.outcome === "fails" ? `${OUTCOME_TEXT.fails}: ${rising === 1 ? "one contaminant ends" : `${rising} contaminants end`} up higher than at the 403.3 rate${eq.missing.length > 0 ? `. Also missing ${eq.missing.join("; ")}` : ""}` : eq.text, eq.cite.text),
        eq.leastText,
        ...r.notes.slice(0, 2),
      ),
    },
    iaqProcedure: iaqp === null ? null : {
      name: title("TEST 2: ASHRAE 62.1 IAQ PROCEDURE"),
      columns: [
        { key: "item", label: "CONTAMINANT OR MIXTURE", widthMm: 62 },
        { key: "peak", label: "HIGHEST PROPOSED", widthMm: 34, align: right },
        { key: "limit", label: "LIMIT", widthMm: 32, align: right },
        { key: "authority", label: "LIMIT SET BY", widthMm: 46 },
        { key: "result", label: "RESULT", widthMm: 82 },
      ],
      rows: [
        ...r.contaminants.flatMap((c) => (c.limit ? [{ item: c.name, peak: c.atProposed ? `${iaqFigure(c.atProposed.peak)} ${unit(c)}` : "—", limit: `${iaqFigure(c.limit.value)} ${unit(c)}`, authority: c.limit.authority, result: c.limit.outcome === "cannot_show" && c.limit.missing.length > 0 ? `${OUTCOME_TEXT.cannot_show}: missing ${c.limit.missing.join("; ")}` : OUTCOME_TEXT[c.limit.outcome] }] : [])),
        ...iaqp.mixtures.map((m) => ({ item: `Mixture: ${m.name}`, peak: m.sum === null ? "—" : iaqFigure(m.sum), limit: "Under 1", authority: iaqp.label, result: m.outcome === "cannot_show" ? `${OUTCOME_TEXT.cannot_show}: missing ${m.missing.join(", ")}` : OUTCOME_TEXT[m.outcome] })),
      ],
      footerNotes: footer(
        sentence(iaqp.text, iaqp.cites.map((c) => c.text).join("; ")),
        `Limits read from: ${iaqp.limitsSource}.`,
        "This is the design calculation only. The procedure also asks for measurements and an occupant evaluation in the finished building.",
        r.notes[0] ?? "",
      ),
    },
  };
}
