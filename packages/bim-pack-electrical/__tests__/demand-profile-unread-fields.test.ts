/** @jest-environment node */
import { demandProfileUnreadFields, necDemandProfile, necDwellingOptionalProfile, necDwellingStandardProfile, necEdition } from "@permitzip/bim-calc";
import { catalogElementId, withUpgradePolicy, type BimElement } from "@permitzip/bim-kernel";
import { ELECTRICAL_SCRIPT_READS, registeredElectricalRules } from "@permitzip/bim-pack-electrical";
import { Building, referenceBuilding } from "../../bim-kernel/__tests__/fixtures/electrical-building";

type Answer = { refused?: string; note?: string; schedule?: string; demand?: { demandVa: number; notes: string[] }; items?: { says: string }[] };
const wholeModel = { complete: true, holdsAll: () => true };
const run = (b: Building, id: string, input: object): Answer => {
  const def = ELECTRICAL_SCRIPT_READS.find((r) => r.id === id);
  if (!def) throw new Error(`no read ${id}`);
  return def.run(b.head, input, wholeModel as never) as Answer;
};

const READS = ["electrical.loads", "electrical.check", "electrical.feeder_proposal", "electrical.transformer_candidates"];
const NEC = necEdition("2023");
const override = { line: "lighting", rule: { kind: "factor", factor: 0.5 }, reason: "Metered diversity" };
const derived = { id: "project.lab", label: "Lab", version: "1", base: "nec-2023", overrides: [override] };
const whole = { ...necDemandProfile(NEC, "other"), id: "project.whole", label: "Whole" };
const lines = whole.lines.map((l) => (l.key === "lighting" ? { ...l, minUnitValeu: 500 } : l));

/** The misspelled name's path, and a profile that has it. */
const WRONG: [string, object][] = [
  ["inventoryonly", { ...derived, inventoryonly: true }],
  ["overrides.lighting.By", { ...derived, overrides: [{ ...override, By: "A. Engineer, PE" }] }],
  ["overrides.lighting.rule.minunits", { ...derived, overrides: [{ ...override, rule: { ...override.rule, minunits: 9 } }] }],
  ["inventoryonly", { ...whole, inventoryonly: true }],
  ["lines.lighting.minUnitValeu", { ...whole, lines }],
];

describe("a misspelled name inside a demand profile given with a read", () => {
  const b = referenceBuilding();
  const ask = (id: string, profile: object) => run(b, id, { panel: "H1", nec_edition: "2023", profile });

  it.each(READS.flatMap((id) => WRONG.map(([path, profile]) => [id, path, profile] as const)))("%s refuses %s", (id, path, profile) => {
    const out = ask(id, profile);
    expect(out.refused).toContain(`doesn't read: ${path}.`);
    expect(out).not.toHaveProperty("schedule");
  });

  it("is named beside the reason when it stops the profile working", () => {
    const { overrides, ...rest } = derived;
    expect(ask("electrical.loads", { ...rest, overides: overrides }).refused).toMatch(/needs a list of overrides.*overides/);
  });

  it.each(READS)("%s stays quiet for the right spelling", (id) => {
    for (const profile of [derived, whole, { ...derived, overrides: [{ ...override, by: "A. Engineer, PE" }] }, { ...derived, inventoryonly: undefined }]) {
      const out = ask(id, profile);
      expect(out.refused).toBeUndefined();
      expect(JSON.stringify(out)).not.toContain("doesn't read");
    }
  });
});

describe("a saved demand profile with a misspelled name", () => {
  /** The record as an older model stores it: put in the model without going through a save. */
  const stored = (profile: { id: string }) => {
    const b = referenceBuilding();
    b.ok({ type: "save_catalog_entry", entry: { type: "demand_profile", name: "project.tmp", description: "", edition: "2023", profile: { ...derived, id: "project.tmp" } } } as never);
    const { [catalogElementId("demand_profile", "project.tmp")]: el, ...rest } = b.head.elements;
    const id = catalogElementId("demand_profile", profile.id);
    b.head = { ...b.head, elements: { ...rest, [id]: { ...el, id, entry: { type: "demand_profile", name: profile.id, description: "", edition: "2023", profile } } as BimElement } };
    return b;
  };
  const says = (out: Answer) => [out.note, ...(out.demand?.notes ?? []), ...(out.items ?? []).map((i) => i.says)].join(" ");

  it.each(READS.flatMap((id) => WRONG.map(([path, profile]) => [id, path, profile as { id: string }] as const)))("%s still answers and names %s", (id, path, profile) => {
    const out = run(stored(profile), id, { panel: "H1", nec_edition: "2023", profile: profile.id });
    expect(out.refused).toBeUndefined();
    expect(says(out)).toContain(`doesn't read: ${path}.`);
  });

  it("gives the numbers it gave before", () => {
    const at = (profile: { id: string }) => run(stored(profile), "electrical.loads", { panel: "H1", nec_edition: "2023", profile: profile.id }).demand?.demandVa;
    expect(at({ ...derived, inventoryonly: true } as { id: string })).toBe(at(derived));
    expect(registeredElectricalRules(stored({ ...derived, inventoryonly: true } as { id: string }).head)).toContainEqual({ id: "project.lab", label: "Lab" });
  });

  it("is named when the panel picks the profile itself", () => {
    const b = stored({ ...derived, inventoryonly: true } as { id: string });
    withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["h1"], values: { "electrical.demand_profile": "project.lab", "electrical.demand_profile_reason": "Lab" } } as never));
    for (const id of READS) expect(says(run(b, id, { panel: "H1", nec_edition: "2023" }))).toContain("doesn't read: inventoryonly.");
  });

  it("is named when a profile given with the read is based on it", () => {
    const b = stored({ ...derived, inventoryonly: true } as { id: string });
    const out = run(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: { ...derived, id: "project.night", base: "project.lab", overrides: [] } });
    expect(out.refused).toBeUndefined();
    expect(says(out)).toContain("project.lab has a field the calculation doesn't read: inventoryonly.");
  });

  it.each(READS)("%s stays quiet for the right spelling", (id) => {
    const out = run(stored(derived), id, { panel: "H1", nec_edition: "2023", profile: "project.lab" });
    expect(out.refused).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain("doesn't read");
  });
});

it("reads every field of the profiles the electrical add-on ships", () => {
  for (const profile of [necDemandProfile(NEC, "other"), necDemandProfile(NEC, "dwelling"), necDwellingOptionalProfile(NEC), necDwellingStandardProfile(NEC)]) expect(demandProfileUnreadFields(profile)).toEqual([]);
});
