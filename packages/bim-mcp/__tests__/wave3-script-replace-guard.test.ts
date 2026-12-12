/**
 * @jest-environment node
 *
 * Runtime non-string guards for `bim_run_script` / `script.replace` /
 * `source-inspect` so malformed tool inputs return a clear field-named refusal
 * instead of throwing `TypeError: e.replace is not a function`.
 */
import { applyReplacements, type ScriptReplacement } from "../src/scripts/previews";
import {
  buildReplaceFailedExcerpt,
  extractErrorLineNumber,
  grepScriptSource,
  isSafeRegexPattern,
  sliceScriptSource,
} from "../src/scripts/source-inspect";
import { validateScriptArg } from "../src/scripts/tools";

const VALID_SOURCE = 'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {} });';

describe("wave3 applyReplacements runtime string guards", () => {
  it("refuses non-string source instead of throwing TypeError", () => {
    for (const badSource of [null, undefined, 42, {}, []]) {
      const res = applyReplacements(badSource as unknown as string, [{ old: "a", new: "b" }]);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.message).toContain("script.source");
    }
  });

  it("refuses non-array or empty replace list", () => {
    for (const badReplace of [null, undefined, "foo", 123, {}, []]) {
      const res = applyReplacements(VALID_SOURCE, badReplace as unknown as readonly ScriptReplacement[]);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.message).toContain("script.replace");
    }
  });

  it("refuses malformed replace entries where old, new, or all have wrong types (no e.replace TypeError)", () => {
    const cases: Array<{ readonly entry: unknown; readonly field: string }> = [
      { entry: null, field: "script.replace[0]" },
      { entry: "not-an-object", field: "script.replace[0]" },
      { entry: [], field: "script.replace[0]" },
      { entry: { new: "ok" }, field: "script.replace[0].old" },
      { entry: { old: 123, new: "ok" }, field: "script.replace[0].old" },
      { entry: { old: { text: "a" }, new: "ok" }, field: "script.replace[0].old" },
      { entry: { old: "", new: "ok" }, field: "script.replace[0].old" },
      { entry: { old: "layout" }, field: "script.replace[0].new" },
      { entry: { old: "layout", new: 99 }, field: "script.replace[0].new" },
      { entry: { old: "layout", new: null }, field: "script.replace[0].new" },
      { entry: { old: "layout", new: "design", all: "yes" }, field: "script.replace[0].all" },
    ];

    for (const { entry, field } of cases) {
      const res = applyReplacements(VALID_SOURCE, [entry as ScriptReplacement]);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.message).toContain(field);
    }
  });

  it("still applies valid exact replacements normally", () => {
    const res = applyReplacements(VALID_SOURCE, [{ old: 'kind: "layout"', new: 'kind: "design"' }]);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.source).toContain('kind: "design"');
  });
});

describe("wave3 validateScriptArg strict field validation", () => {
  it("refuses non-object and malformed script payloads with offending field names", () => {
    const cases: Array<{ readonly input: unknown; readonly expectedField: string }> = [
      { input: null, expectedField: "script must be an object" },
      { input: "inline code", expectedField: "script must be an object" },
      { input: [], expectedField: "script must be an object" },
      { input: {}, expectedField: "script must specify" },
      { input: { source: 42 }, expectedField: "script.source" },
      { input: { source: "" }, expectedField: "script.source" },
      { input: { source: VALID_SOURCE, reads: "levels" }, expectedField: "script.reads" },
      { input: { id: 99 }, expectedField: "script.id" },
      { input: { id: "" }, expectedField: "script.id" },
      { input: { id: "scr_abc", replace: "bad" }, expectedField: "script.replace" },
      { input: { id: "scr_abc", replace: [] }, expectedField: "script.replace" },
      { input: { id: "scr_abc", replace: [{ old: 123, new: "x" }] }, expectedField: "script.replace[0].old" },
      { input: { id: "scr_abc", replace: [{ old: "x", new: { nested: true } }] }, expectedField: "script.replace[0].new" },
      { input: { id: "scr_abc", replace: [{ old: "x", new: "y", all: 1 }] }, expectedField: "script.replace[0].all" },
      { input: { key: "acme.demo", version: 1 }, expectedField: "script.version" },
      { input: { key: 42, version: "1.0.0" }, expectedField: "script.key" },
    ];

    for (const { input, expectedField } of cases) {
      const res = validateScriptArg(input);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.message).toContain(expectedField);
    }
  });

  it("accepts valid inline, kept-with-replace, and saved script arguments", () => {
    expect(validateScriptArg({ source: VALID_SOURCE, reads: { levels: true } }).ok).toBe(true);
    expect(validateScriptArg({ id: "scr_abc", replace: [{ old: "a", new: "b", all: true }] }).ok).toBe(true);
    expect(validateScriptArg({ key: "acme.demo", version: "1.0.0" }).ok).toBe(true);
  });
});

describe("wave3 source-inspect runtime non-string safety", () => {
  it("never throws TypeError when source, pattern, failedOld, or message are non-strings", () => {
    expect(sliceScriptSource(null as unknown as string, { start: 1, end: 5 }).total_lines).toBe(0);
    expect(isSafeRegexPattern(123 as unknown as string)).toBe(false);
    expect(grepScriptSource(VALID_SOURCE, 123 as unknown as string).match_count).toBe(0);
    expect(grepScriptSource(null as unknown as string, "defineScript").total_lines).toBe(0);
    expect(extractErrorLineNumber({ line: 3 } as unknown as string)).toBeNull();
    expect(() => buildReplaceFailedExcerpt(VALID_SOURCE, 42 as unknown as string)).not.toThrow();
    expect(() => buildReplaceFailedExcerpt(null as unknown as string, "layout")).not.toThrow();
  });
});
