/** @jest-environment node */
import { activeLintRules } from "@permitzip/bim-lint";
import { activePackSet, PackSet, withPackSet } from "@permitzip/bim-pack/runtime";
import { addOnPack as geotech } from "@permitzip/bim-pack-geotech";
import examples from "../rule-examples.json";
import exceptions from "../rule-exceptions.json";

// Each shard has the whole registry and manifest. The suites themselves check
// the findings, so this test never has to run another suite or collect results.
it("gives every shipped check one suite that reports it or an explicit exception", () => {
  // Include the optional pack only while enumerating the rules covered by this manifest.
  const packs = PackSet.create([...activePackSet().packs, geotech]);
  const registered = withPackSet(packs, () => activeLintRules().map(rule => rule.id));
  const declared = [...Object.values(examples).flat(), ...Object.keys(exceptions)];
  const missing = registered.filter(id => !declared.includes(id));
  if (missing.length) throw new Error(
    `Add a failing model to a Jest suite and run LintEngine. In tools/jest/rule-examples.json add these lines under the path of that suite:\n` +
    missing.map(id => `    "${id}"`).join(",\n"),
  );
  // Reject stale entries and a rule listed both as an example and an exception.
  expect(declared.sort()).toEqual(registered.sort());
});
