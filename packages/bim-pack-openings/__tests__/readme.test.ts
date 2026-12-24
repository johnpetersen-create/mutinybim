/** @jest-environment node */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALL_RULE_IDS } from "../src";

const readme = readFileSync(join(__dirname, "..", "README.md"), "utf8");

describe("README", () => {
  it("states the basis of every rule id", () => {
    const basis = readme.slice(readme.indexOf("## Basis and review"));
    expect(basis.length).toBeGreaterThan(0);
    for (const id of ALL_RULE_IDS) expect([id, basis.includes(`\`${id}\``)]).toEqual([id, true]);
  });

  it("says the checks are a drafting aid and read only tables saved in the model", () => {
    expect(readme).toMatch(/drafting aid, not a code finding/);
    expect(readme).toMatch(/reads only rating tables saved in the model/);
  });

  it("explains the two hardware set fields and the Architecture requirement", () => {
    expect(readme).toMatch(/openings\.hardware_set/);
    expect(readme).toMatch(/arch\.hardware_set/);
    expect(readme).toMatch(/needs the Architecture add-on/);
  });

  it("lists the five open trade questions", () => {
    const q = readme.slice(readme.indexOf("Open trade questions"));
    expect(q.match(/^\d\. /gm)?.length).toBe(5);
  });
});
