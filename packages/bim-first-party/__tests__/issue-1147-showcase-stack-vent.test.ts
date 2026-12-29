/**
 * @jest-environment node
 *
 * #1147: stack-vent-check gave seven findings on the Showcase model, all false. The Showcase toilet
 * rooms are individually vented (each lavatory) and wet vented (each water closet, IPC 912); none of
 * their piping is stack-vented.
 */
import { checkStackVenting } from "@permitzip/bim-pack-plumbing";
import { activeLintRules, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed";

describe("#1147 Showcase: no stack-vent-check findings", () => {
  const model = createShowcaseDemoModel("issue-1147-showcase");

  it("still has the piping the false findings were on", () => {
    // The fixture drops, the lavatory's individual vent and the two-storey stack the seven findings named.
    for (const id of ["san-ks1-s3", "san-lav1-s3", "san-lav2-s3", "san-lav3-s3", "san-lav4-s3", "vent-lav102-s2", "san-stack-s2", "wc-101", "wc-102", "wc-201", "wc-202"]) {
      expect(model.elements[id]).toBeDefined();
    }
  });

  it("the issue ruleset gives no stack-vent-check finding, and only the capped vent P-119 draws on purpose under unvented-fixture-trap", () => {
    const eng = new LintEngine(activeLintRules());
    eng.build(model, []);
    const findings = eng.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } });
    expect(activeLintRules().some((r) => r.id === "stack-vent-check")).toBe(true);
    expect(findings.filter((f) => f.rule === "stack-vent-check" || f.rule === "unvented-fixture-trap").map((f) => [f.rule, f.subject, f.elementIds[0]])).toEqual([["unvented-fixture-trap", "fixture_vent_capped", "p119-lav-f"]]);
    expect(checkStackVenting(model)).toEqual([]);
  });
});
