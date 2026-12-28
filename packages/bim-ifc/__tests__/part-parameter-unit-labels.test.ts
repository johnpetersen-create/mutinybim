/**
 * @jest-environment node
 *
 * A part parameter is written under its label, with its value in the file's own unit: a pressure stored in psi is
 * written in pascals. So a label that names the unit the value is stored in says the wrong thing in the file:
 * "Design pressure drop (psi)" read 82737.09 (#258, item 12). The editor already prints the unit after the value,
 * so the label names none.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { PART_TYPE_POINT, asElementId, parameterOfParamDef, type BimElement, type ParamDef, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { LEGACY_PARAM_UNIT_SUFFIXES, UNITS, isLegacyParamUnit, isUnitCode } from "@permitzip/bim-units";
import { exportIfc } from "../src";
import { measureOf } from "../src/units";
import { syntheticModel, PROJECT_ID, TIME_STAMP } from "./c5i-model";

const PSI = 6894.757293168361;

/** The words a label could use to name a parameter's stored unit ("psi", "lb", "HP"). */
function unitWords(p: ParamDef, storedUnit: string | undefined): string[] {
  const words = new Set<string>();
  if (p.unit && isLegacyParamUnit(p.unit)) words.add(LEGACY_PARAM_UNIT_SUFFIXES[p.unit].trim());
  if (storedUnit && isUnitCode(storedUnit)) {
    const u = UNITS[storedUnit];
    for (const w of [u.code, u.symbol, ...(u.aliases ?? [])]) words.add(w);
  }
  return [...words].filter((w) => w.length > 0);
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const names = (label: string, word: string): boolean => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(word)}($|[^\\p{L}\\p{N}])`, "iu").test(label);

function partTypes(): Array<readonly [string, PartTypeDefinition]> {
  const library = activePackSet().items(PART_TYPE_POINT).map((row) => [row.entry.id, row.entry.definition] as const);
  const showcase = Object.values(createShowcaseDemoModel("showcase-units").elements)
    .filter((e): e is Extract<BimElement, { kind: "part_type" }> => e.kind === "part_type")
    .map((e) => [`showcase ${e.definition.familyName}`, e.definition] as const);
  return [...library, ...showcase];
}

it("no first-party part parameter whose value the file converts names its stored unit in its label", () => {
  const wrong: string[] = [];
  let converted = 0;
  for (const [id, def] of partTypes()) {
    for (const [scope, params] of [["type", def.typeParams], ["instance", def.instanceParams]] as const) {
      for (const p of params) {
        if (p.kind !== "number") continue;
        const q = parameterOfParamDef(p, scope);
        if (q.valueType !== "quantity") continue;
        const m = measureOf(1, q.storedUnit);
        if (Math.abs(m.value - 1) < 1e-9) continue;
        converted += 1;
        const word = unitWords(p, q.storedUnit).find((w) => names(p.label, w));
        if (word) wrong.push(`${id}: "${p.label}" names ${word}, but the file writes ${p.name} in ${m.measure}`);
      }
    }
  }
  expect(converted).toBeGreaterThan(20);
  expect([...new Set(wrong)]).toEqual([]);
});

it("writes a backflow preventer's design pressure drop in pascals under a label that names no unit", () => {
  const entry = activePackSet().items(PART_TYPE_POINT).find((row) => row.entry.id === "builtin:plumbing-rpz@1")?.entry;
  if (!entry) throw new Error("the plumbing add-on's RPZ backflow preventer");
  const rpz = [
    { id: asElementId("pt-rpz"), kind: "part_type", version: 1, authoredRev: {}, definition: entry.definition },
    { id: asElementId("rpz-1"), kind: "part", version: 1, authoredRev: {}, typeId: asElementId("pt-rpz"), levelId: asElementId("lvl-1"), position: { x: 2000, y: 3000 }, offsetMm: 900, rotationDeg: 0, mark: "BFP-1", values: {} },
  ] as BimElement[];
  const out = exportIfc({ model: syntheticModel(rpz), project: { id: PROJECT_ID, name: "Synthetic backflow preventer" }, timeStamp: TIME_STAMP });
  const pressures = [...out.text.matchAll(/IFCPROPERTYSINGLEVALUE\('([^']*)',\$,IFCPRESSUREMEASURE\(([^)]*)\)/g)].map((m) => [m[1], Number(m[2])] as const);
  expect(pressures).toHaveLength(1);
  const [label, pa] = pressures[0] ?? ["", 0];
  expect(label).toBe("Design pressure drop");
  expect(pa).toBeCloseTo(12 * PSI, 6);
  // The file's pressure unit is the pascal, which is what the value is in.
  expect(out.text).toMatch(/IFCSIUNIT\(\*,\.PRESSUREUNIT\.,\$,\.PASCAL\.\)/);
});

it("exports the rated sprinkler's minimum pressure in pascals and retains its K-factor", () => {
  const definition = partTypes().find(([, d]) => d.familyName === "Sample wet outlet" && d.typeName === "Rated sprinkler")?.[1];
  if (!definition) throw new Error("Missing FP-601 rated sprinkler");
  const outlet = [
    { id: asElementId("pt-fp"), kind: "part_type", version: 1, authoredRev: {}, definition },
    { id: asElementId("fp-1"), kind: "part", version: 1, authoredRev: {}, typeId: asElementId("pt-fp"), levelId: asElementId("lvl-1"), position: { x: 2000, y: 3000 }, offsetMm: 2500, rotationDeg: 0, mark: "FP-1", values: {} },
  ] as BimElement[];
  const { text } = exportIfc({ model: syntheticModel(outlet), project: { id: PROJECT_ID, name: "Synthetic wet sprinkler" }, timeStamp: TIME_STAMP });
  const pressure = /IFCPROPERTYSINGLEVALUE\('Minimum pressure',\$,IFCPRESSUREMEASURE\(([^)]*)\)/.exec(text);
  const factor = /IFCPROPERTYSINGLEVALUE\('K-factor',\$,IFCREAL\(([^)]*)\)/.exec(text);
  expect(Number(pressure?.[1])).toBeCloseTo(7 * PSI, 6);
  expect(Number(factor?.[1])).toBeCloseTo(5.6, 6);
});
