/**
 * The demand-profile detail lives on the kit entries that do the work, not in
 * ctx.read's summary (#1098 review, finding 6; #1118 keeps reference results
 * small). Searches for the profile's grammar, load classes and a panel's own
 * facts still find the entry that explains them.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { KIT_ENTRIES, searchReference } from "../src/reference";

const top = (query: string, n = 3) => searchReference(query, n).map((hit) => hit.name);
const summary = (name: string) => KIT_ENTRIES.find((entry) => entry.name === name)!.summary;

describe("demand profile reference entries", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("keeps ctx.read short and points at the demand-profile entries and example", () => {
    const read = summary("ctx.read");
    expect(read.length).toBeLessThan(2_000);
    expect(read).toContain("electrical.saveDemandProfile");
    expect(read).toContain("electrical.setDemandProfile");
    expect(read).toContain('bim_script_reference({ example: "demand-profile" })');
    expect(read).not.toContain("value_by_count");
    expect(read).not.toContain("electrical.demand_area_zone");
  });

  it.each([
    ["demand profile", "electrical.saveDemandProfile"],
    ["save demand profile", "electrical.saveDemandProfile"],
    ["formula rule", "electrical.saveDemandProfile"],
    ["load class", "electrical.saveDemandProfile"],
    ["load classes", "electrical.saveDemandProfile"],
    ["EV charging", "electrical.saveDemandProfile"],
    ["panel demand facts", "electrical.setDemandProfile"],
    ["panel override", "electrical.setDemandProfile"],
    ["floor area", "electrical.setDemandProfile"],
    ["floor area ratio", "civil.yieldStudy"],
    ["maximum floor area", "civil.yieldStudy"],
    ["electrical.demand_area_zone", "electrical.setDemandProfile"],
    ["dwelling_optional", "ctx.read"],
    ["dwelling_standard", "ctx.read"],
    ["E-204", "ctx.read"],
    ["E-210", "ctx.read"],
  ])("%s finds %s in the first three", (query, name) => {
    expect(top(query)).toContain(name);
  });

  it("carries the grammar on saveDemandProfile and the node detail on setDemandProfile", () => {
    expect(summary("electrical.saveDemandProfile")).toMatch(/`formula`.*unit-checked/);
    expect(summary("electrical.saveDemandProfile")).toContain('kind: "load_classes"');
    expect(summary("electrical.setDemandProfile")).toContain("electrical.demand_facts");
    expect(summary("electrical.setDemandProfile")).toContain("electrical.demand_area_zone");
  });
});
