/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * A linked run is never left out of a trade the same run would have once imported. Two matchers read a system's words:
 * the importer's must settle on one kind of system, and the linked reader's keeps every trade that fits
 * (`statedSystemDisciplines`). Here made-up pipes and ducts, one to a system, go through the importer itself, and the
 * linked answer for the same facts must contain the imported run's trade. More trades is fine; a missing one fails.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { linkedObjectDisciplines, shownDisciplinesOf, statedSystemDisciplines, type LinkedSystem, type MepSystem, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { activeServiceRegistry } from "../../bim-kernel/src/services/registry";
import { material, plan, segment, start } from "./revit-mep-fixtures";

installFirstPartyAddOns();

type Domain = "pipe" | "duct";
const CLASSES = { pipe: "IFCPIPESEGMENT", duct: "IFCDUCTSEGMENT" } as const;

const NAMES = [
  "Ventilation", "Ventilation 1", "Vent hood exhaust", "Sanitary vent", "Sanitary drainage", "Storm drainage", "Roof storm", "Site storm", "Kitchen grease waste",
  "Heating hot water", "Heating hot water supply", "Hot water return", "Chilled water supply", "Condensate drain", "Compressed air", "Natural gas - rooftop",
  "Domestic Cold Water 1", "Domestic Hot Water Recirculation", "Fire Protection Wet", "Fire Protection Pre-Action", "Supply Air - AHU 2", "Return air plenum", "Event hall", "Other 3", "S-1",
];

/**
 * Names the importer misreads: it looks for a service's label anywhere in the words, and these hold "vent" inside a longer one.
 * Once the importer reads whole words, the cases for these fail on purpose: take them out then. The linked answer is right either way.
 */
const PART_OF_A_WORD = ["Ventilation", "Ventilation 1", "Event hall"];
/** A system of the author's own naming. The importer takes it for the first service whose IFC type is also USERDEFINED. */
const NO_SERVICE: LinkedSystem = { name: "X-7", objectType: "Special gases" };

/** Runs the importer puts in its catch-all kind: it knows no trade for them, so there is none to hold the linked answer to. */
const UNKNOWN = "other";

const services = activeServiceRegistry().rows.filter((row) => row.asSystem);

/** Every way a file may state each service this kind of run can carry, then names as people write them. */
const statedFor = (domain: Domain): readonly LinkedSystem[] => [
  ...services.filter((row) => row.connector === domain && row.id !== UNKNOWN).flatMap(({ label, ifc: { objectType, predefinedType } }) => [
    { name: `Unit A ${label} 1` }, { name: "S-1", objectType: label },
    ...(objectType ? [{ name: "S-1", objectType }] : []),
    ...(predefinedType && predefinedType !== "NOTDEFINED" && predefinedType !== "USERDEFINED" ? [{ name: "S-1", predefinedType }, { name: label, predefinedType }] : []),
  ]),
  ...NAMES.map((name) => ({ name })),
  NO_SERVICE,
];

interface Both { readonly stated: LinkedSystem; readonly kind: string; readonly imported: readonly string[]; readonly linked: readonly string[]; readonly untyped: readonly string[] }

/** Each stated system with a run of its own, imported in one file; those the importer gives no system to stay linked and are left out. */
function bothWays(domain: Domain): readonly Both[] {
  const t = start();
  const all = statedFor(domain), runs = all.map((stated, i) => {
    const piece = segment(t, CLASSES[domain], `Run ${i}`, [0, i * 1000, 3000], [3000, i * 1000, 3000], domain === "pipe" ? { r: 24.13 } : { w: 400, h: 300 });
    const words = [stated.name, null, stated.objectType].map((word) => (word ? `'${word}'` : "$"));
    const group = t.add("IFCDISTRIBUTIONSYSTEM", `${t.guid()},$,${words.join(",")},$,.${stated.predefinedType ?? (stated.objectType ? "USERDEFINED" : "NOTDEFINED")}.`);
    t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(#${piece.id}),$,#${group}`);
    return piece.id;
  });
  if (domain === "pipe") material(t, "PVC", runs);
  const { records } = plan(t);
  const elements = Object.fromEntries(records.map((record) => [record.id, record])) as ModelState["elements"];
  const systems = new Map(records.filter((r): r is MepSystem => r.kind === "mep_system").map((system) => [system.id as string, system]));
  return records.filter((r): r is RunSegment => r.kind === "run_segment").flatMap((run) => {
    // Runs lie a metre apart, in order.
    const stated = all[Math.round(run.start.y / 1000)], system = systems.get(run.systemId);
    if (!stated || !system) return [];
    const answer = (ifcClass: string) => linkedObjectDisciplines({ ifcClass, systems: [stated] });
    return [{ stated, kind: system.systemKind, imported: shownDisciplinesOf(elements, run), linked: answer(CLASSES[domain]), untyped: answer("IFCFLOWSEGMENT") }];
  });
}

describe.each<[Domain]>([["pipe"], ["duct"]])("a %s in a system of a file", (domain) => {
  const rows = bothWays(domain), known = rows.filter((row) => row.kind !== UNKNOWN);

  it("comes in for every service it can carry, so each is compared", () => {
    const compared = new Set(known.map((row) => row.stated.name));
    expect(services.filter((row) => row.connector === domain && row.id !== UNKNOWN && !compared.has(`Unit A ${row.label} 1`)).map((row) => row.label)).toEqual([]);
  });

  it("shows, linked, under every trade it has imported, whether or not its class says what kind of run it is", () => {
    const missing = known.flatMap(({ stated, kind, imported, linked, untyped }) => imported.filter((own) => !linked.includes(own) || !untyped.includes(own)).map((own) => ({ stated, kind, own, linked, untyped })));
    expect(missing).toEqual([]);
  });
});

it("a pipe in a system of a kind no service here has keeps every trade it may be when linked", () => {
  const row = bothWays("pipe").find(({ stated }) => stated === NO_SERVICE);
  expect(row).toMatchObject({ kind: "hydronic_supply", imported: ["mechanical"] });
  expect([...(row?.linked ?? [])].sort()).toEqual(["fire_protection", "mechanical", "plumbing"]);
});

it.each(PART_OF_A_WORD)("a pipe in \"%s\", which the importer takes for a vent, keeps every trade it may be when linked", (name) => {
  const row = bothWays("pipe").find(({ stated }) => stated.name === name);
  expect(row).toMatchObject({ kind: "vent", imported: ["plumbing"] });
  expect(statedSystemDisciplines({ name })).toMatchObject({ disciplines: [], known: false });
  expect([...(row?.linked ?? [])].sort()).toEqual(["fire_protection", "mechanical", "plumbing"]);
});
