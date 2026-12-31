// SPDX-License-Identifier: Apache-2.0
import {
  areaText, elementsOfKind, SPACE_ASSEMBLY_PARTS, formScheduleSupport, lengthText, SIMILAR_SPACE_LABELS, similarSpaces, unitSystemOf,
  type FormScheduleDef, type FormTemplate, type ModelState, type SimilarAssemblyPart, type SimilarSpaceComparison, type SimilarSpaceProperty, type SpaceAssemblies, type SimilarSpaceWeights, type SpaceTraits, type UnitSystem,
} from "@permitzip/bim-kernel";

/** The sheet compares every property alike; a script states its own weights (`building.similarSpaces`). */
export const SIMILAR_SPACES_FORM_WEIGHTS: SimilarSpaceWeights = { use: 1, area: 1, aspect: 1, ceilingHeight: 1, exteriorWallLength: 1, doors: 1, assemblies: 1 };
const LIMIT = 5;

const template: FormTemplate = {
  name: "Rooms like this one", title: "Rooms like this one", header: { columns: 1, fields: [] }, notes: [],
  body: { layout: "rows", columns: [
    { heading: "NO.", value: "{number}", widthMm: 11 },
    { heading: "ROOM", value: "{name}", widthMm: 30, align: "left" },
    { heading: "MATCH", value: "{weighted}", widthMm: 13 },
    { heading: "USE", value: "{use}", widthMm: 22 },
    { heading: "AREA", value: "{area}", widthMm: 23 },
    { heading: "ASPECT", value: "{aspect}", widthMm: 17 },
    { heading: "CEILING", value: "{ceilingHeight}", widthMm: 20 },
    { heading: "EXT. WALL", value: "{exteriorWallLength}", widthMm: 20 },
    { heading: "DOORS", value: "{doors}", widthMm: 16 },
    { heading: "ASSEMBLIES", value: "{assemblies}", widthMm: 42, align: "left" },
    { heading: "MISSING", value: "{missing}", widthMm: 34, align: "left" },
    { heading: "HAS, THE QUERY HASN'T", value: "{extra}", widthMm: 44, align: "left" },
  ] },
};

/** A part type by its family alone ("Desk" of "Desk: 1500 x 750"), each family once. */
const families = (labels: readonly string[]): string[] => [...new Set(labels.map((l) => l.split(": ")[0] ?? l))];

/** A long list cut to its first few, with how many more. */
const few = (items: readonly string[], n = 2): string => items.length <= n ? items.join(", ") : `${items.slice(0, n).join(", ")} +${items.length - n} more`;

const SHORT: Readonly<Record<SimilarSpaceProperty, string>> = {
  use: "use", area: "area", aspect: "aspect", ceilingHeight: "ceiling", exteriorWallLength: "ext. wall", doors: "doors", assemblies: "assemblies",
};

/** Each assembly part's short name on the sheet. */
const PART_SHORT: Readonly<Record<(typeof SPACE_ASSEMBLY_PARTS)[number], string>> = { walls: "walls", floor: "floor", above: "above", ceiling: "ceiling" };

/** Active parts for a query room: always walls/floor/above, plus ceiling when a ceiling exists over it. */
const queryParts = (a: SpaceAssemblies) => SPACE_ASSEMBLY_PARTS.filter((p) => p !== "ceiling" || !a.ceiling.absent);

/** The query's assemblies: each part's build-up names, or MISSING. */
function queryAssembliesText(a: SpaceAssemblies): string {
  return queryParts(a).map((p) => {
    const r = a[p];
    return `${PART_SHORT[p]} ${r.assemblies === null ? "MISSING" : few(r.assemblies.map((x) => x.name), 1)}`;
  }).join("; ");
}

/** A match's assemblies: the property's closeness, then each part's (MISSING where either room can't give it). */
function matchAssembliesText(p: SimilarSpaceComparison): string {
  const parts = (p.parts ?? []).map((x: SimilarAssemblyPart) => `${PART_SHORT[x.part]} ${x.close === null ? "MISSING" : x.close.toFixed(2)}`).join(", ");
  return p.close === null ? `MISSING (${parts})` : `${p.close.toFixed(2)}: ${parts}`;
}

const sideText = (s: "query" | "match" | "both" | undefined): string => s === "query" ? "this room" : s === "both" ? "both" : "match";

function valueText(name: SimilarSpaceProperty, v: number | string | null, units: UnitSystem, useName: (id: string) => string): string {
  if (v === null) return "MISSING";
  if (name === "use") return useName(String(v));
  if (name === "assemblies") return String(v);
  const n = Number(v);
  if (name === "area") return areaText(n * 1_000_000, units);
  if (name === "aspect") return `${n.toFixed(2)} : 1`;
  if (name === "ceilingHeight") return lengthText(n, units);
  if (name === "exteriorWallLength") return lengthText(n * 1000, units);
  return String(n);
}

/** Re-evaluated against each revision: the stored schedule holds only the query space and the column template. */
export const SIMILAR_SPACES_FORM: FormScheduleDef = {
  kind: "architecture.similar_spaces", label: template.name, template, boundTo: "space",
  subjects: model => elementsOfKind(model.elements, "space").map(({ id, number, name }) => ({ id, name: [number, name].filter(Boolean).join(" ") })),
  readOnlyHint: "Edit the rooms, their walls or doors to change the comparison.",
  evaluate(model, def) {
    const problem = (reason: string) => formScheduleSupport.empty(def, "ROOMS LIKE THIS ONE", reason);
    const query = def.elementId ? model.elements[def.elementId] : undefined;
    if (query?.kind !== "space") return problem("Select a room to compare the others with.");
    const read = similarSpaces(model.elements, query.id, { weights: SIMILAR_SPACES_FORM_WEIGHTS, limit: LIMIT });
    if ("refused" in read) return problem(read.refused);
    const units = unitSystemOf(model as Pick<ModelState, "elements" | "settings">);
    /** A use by the name its own space gives it. */
    const useOf = (spaceId: string) => (id: string): string => {
      const s = model.elements[spaceId];
      return (s?.kind === "space" ? s.use?.name : undefined) ?? id;
    };
    const traitText = (t: SpaceTraits, name: SimilarSpaceProperty) => name === "assemblies" ? queryAssembliesText(t.assemblies) : valueText(name, t.traits[name].value, units, useOf(t.spaceId));
    const compared = (spaceId: string, p: SimilarSpaceComparison) => p.name === "assemblies" ? matchAssembliesText(p) : p.close === null ? "MISSING" : `${valueText(p.name, p.match, units, useOf(spaceId))} (${p.close.toFixed(2)})`;
    const queryCells: Record<string, string> = {
      number: query.number, name: query.name, weighted: "QUERY",
      ...Object.fromEntries((Object.keys(SHORT) as SimilarSpaceProperty[]).map((n) => [n, traitText(read.query, n)])),
      missing: [
        ...(Object.keys(SHORT) as SimilarSpaceProperty[]).filter((n) => read.query.traits[n].value === null).map((n) => SHORT[n]),
        ...(read.query.traits.assemblies.value === null ? [] : queryParts(read.query.assemblies).filter((p) => read.query.assemblies[p].assemblies === null).map((p) => `${PART_SHORT[p]} assembly`)),
      ].join(", "),
      extra: [read.query.wallTypes.length ? `walls: ${few(read.query.wallTypes)}` : "", read.query.partTypes.length ? `parts: ${few(families(read.query.partTypes))}` : ""].filter(Boolean).join("; "),
    };
    const rows = [
      { ids: [query.id], value: (key: string) => queryCells[key] ?? "" },
      ...read.results.map((m) => {
        const cells: Record<string, string> = {
          number: m.number, name: m.name, weighted: m.weighted.toFixed(2),
          ...Object.fromEntries(m.properties.map((p) => [p.name, compared(m.spaceId, p)])),
          missing: m.properties.flatMap((p) => {
            if (p.missing) return [`${SHORT[p.name]} (${sideText(p.missing.side)})`];
            // A part of the assemblies either room can't give counts 0: say which.
            return (p.parts ?? []).filter((x) => x.missing).map((x) => `${PART_SHORT[x.part]} assembly (${sideText(x.missing?.side)})`);
          }).join(", "),
          extra: [
            m.extra.wallTypes.length ? `walls: ${few(m.extra.wallTypes)}` : "",
            m.extra.partTypes.length ? `parts: ${few(families(m.extra.partTypes))}` : "",
            m.extra.openQuestions.length ? `open questions: ${few(m.extra.openQuestions.map((q) => q.number))}` : "",
          ].filter(Boolean).join("; "),
        };
        return { ids: [m.spaceId], value: (key: string) => cells[key] ?? "" };
      }),
    ];
    const form = formScheduleSupport.listForm(model, def, rows);
    const weights = Object.entries(read.weights).map(([n, w]) => `${SIMILAR_SPACE_LABELS[n as SimilarSpaceProperty].toLowerCase()} ${w}`).join(", ");
    const left = read.excluded.length ? ` Left out: ${read.excluded.map((e) => `${e.number} (${e.reason})`).join(", ")}.` : "";
    return {
      ...form,
      title: `${form.title} — ${[query.number, query.name].filter(Boolean).join(" ")}`,
      footer: `Weights: ${weights}. Each cell: the room's value (closeness, 1 = the same). MATCH is the weighted mean; a missing property or part counts 0. ${read.compared} rooms compared, ${read.results.length} shown.${left}`,
    };
  },
};
