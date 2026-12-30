/** @jest-environment node */
import { scriptDefaultExport } from "@permitzip/bim-library";
import { lintScript, scriptPreflight } from "@permitzip/bim-script";
import { scriptAsPlainCode } from "../src/child";

const kit = 'import { defineScript } from "@permitzip/bim-script";';
const definition = 'defineScript({ kind: "layout", reads: {}, parameters: {}, run() {} });';

describe("default export in a script", () => {
  it.each([
    "",
    " ",
    "\n",
    "function helper(){return 1}",
    "function helper(){return 1} /* ready */ ",
    'const label = "}export default 42"; /* }export default 0 */ function f(){}',
    "const pattern = /}export default /; function f(){}",
    'const label = "; export default 42"; /* ; export default 0 */ ',
    'const inch = /"/;\n',
    'const inches = () => { return /* unit */ /"/; }; ',
    'const separator = /; export default /; ',
    'const marks = /[/"\']/; ',
    'const slash = /\\/"/; ',
    "const ratio = 10 / 2 / 5; ",
    "const ratio = 10 / 2; ",
  ])(
    "checks and binds the same export with %j between statements",
    (between) => {
      const source = kit + between + "export default " + definition;
      expect(lintScript(source)).toEqual([]);
      expect(scriptAsPlainCode(source)).toBe("const { defineScript } = __kit;" + between + "__exports.default = " + definition);
    },
  );

  it.each(["; ", "", "\n"])("ignores export text in a regexp after an if condition with separator %j", (separator) => {
    const helper = "function helper(s){if (s && s.trim()) /[}export default ]/.test(s);return 1}";
    const before = helper + separator;
    const source = kit + before + "export default " + definition;
    const exportAt = kit.length + before.length;
    expect(scriptDefaultExport(source)).toEqual({ exportAt, defaultAt: exportAt + 7, definesScript: true });
    expect(lintScript(source)).toEqual([]);
    expect(scriptAsPlainCode(source)).toBe("const { defineScript } = __kit;" + before + "__exports.default = " + definition);
  });

  it("does not find a default when the only export is inside a conditional regexp", () => {
    const source = kit + 'function f(s){ if (s) /[}export default ]/.test(s) }';
    expect(scriptDefaultExport(source)).toBeNull();
    expect(scriptAsPlainCode(source)).not.toContain("__exports.default");
  });

  it("keeps division after a call visible before a compact helper export", () => {
    const helper = 'function f(){return Math.abs(12) / 2}';
    const source = kit + helper + "export default " + definition;
    expect(lintScript(source)).toEqual([]);
    expect(scriptAsPlainCode(source)).toBe("const { defineScript } = __kit;" + helper + "__exports.default = " + definition);
  });

  it("checks the manifest after a helper ends on the same line", () => {
    const source = kit + 'function f(){}export default defineScript({kind:"route",reads:{},parameters:{n:{type:"number"}},run(){}})';
    expect(scriptPreflight(source).findings).toEqual([
      expect.objectContaining({ line: 1, rule: "parameters", message: expect.stringContaining("parameters.n.label") }),
    ]);
  });

  it("still rejects a non-script export after a helper", () => {
    const source = kit + '\nfunction f(){return {kind:"layout"}}export default f();';
    expect(lintScript(source)).toEqual([
      expect.objectContaining({ line: 2, rule: "shape", message: expect.stringContaining("isn't defineScript") }),
    ]);
  });

  it.each([
    [" /* value */ ", " "],
    ["/**/", "/**/"],
    ["\n  ", "\n  "],
    [" // next line\n", " /* layout */ "],
  ])("only replaces the export tokens with %j and %j between them and the definition", (before, after) => {
    const source = kit + "export" + before + "default" + after + definition;
    expect(lintScript(source)).toEqual([]);
    expect(scriptAsPlainCode(source)).toBe("const { defineScript } = __kit;__exports.default" + before + "=" + after + definition);
  });

  it("still rejects a different default value next to a commented-out definition", () => {
    const source = kit + '\nexport /* note */ default /* defineScript(...) */ { kind: "layout" };';
    expect(lintScript(source)).toEqual([expect.objectContaining({ line: 2, rule: "shape", message: expect.stringContaining("isn\'t defineScript") })]);
  });

  it("rejects a literal default followed by a separate script call", () => {
    const source = kit + 'export default "sample"\n' + definition;
    expect(lintScript(source)).toEqual([expect.objectContaining({ line: 1, rule: "shape" })]);
  });

  it("reports the line of an inline export that is not a script definition", () => {
    expect(lintScript(kit + '\nconst value = { kind: "layout" }; export default value;')).toEqual([
      expect.objectContaining({ rule: "shape", line: 2, message: expect.stringContaining("isn't defineScript") }),
    ]);
  });

  it("ignores an export inside a label or comment", () => {
    const source = kit + '\nconst label = "; export default defineScript("; // ; export default ' + definition;
    expect(lintScript(source)).toEqual([expect.objectContaining({ line: 0, message: expect.stringContaining("has no") })]);
    expect(scriptAsPlainCode(source)).not.toContain("__exports.default");
  });
});
