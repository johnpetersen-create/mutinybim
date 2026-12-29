/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isCutOff } from "../src/ifc-complete";

const HEADER = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\n";
const objects = (n: number) => Array.from({ length: n }, (_, i) => `#${i + 1}=IFCCARTESIANPOINT((${i}.,0.,0.));`).join("\n");
const body = (n: number) => `${HEADER}DATA;\n${objects(n)}\n`;
const END = "ENDSEC;\nEND-ISO-10303-21;\n";

let folder: string;
beforeAll(async () => { folder = await mkdtemp(join(tmpdir(), "ifc-complete-")); });
afterAll(async () => { await rm(folder, { recursive: true, force: true }); });
const cutOff = async (text: string) => {
  const path = join(folder, "file.ifc");
  await writeFile(path, text);
  return isCutOff(path);
};

// Few enough to be read whole, and many more than the end that is read.
describe.each([3, 20_000])("a file of %i objects", (n) => {
  const file = body(n);

  it.each([
    ["ends as written", END],
    ["lacks only its end line", "ENDSEC;"],
    ["ends without its last semicolon", "ENDSEC;\nEND-ISO-10303-21"],
    ["has other line endings", "ENDSEC;\r\nEND-ISO-10303-21;\r\n"],
    ["has blank lines and spaces after it", `ENDSEC;\n\n   \t\n${" ".repeat(200_000)}`],
    ["is padded with zeros", `${END}${"\0".repeat(500)}`],
    ["has comments after it", "ENDSEC;\n/* written by 'x; */\nEND-ISO-10303-21;\n/* end */"],
    ["has a comment and no end line", "ENDSEC; /* made; by hand */"],
    ["has a comment before it", "/* that's all */\nENDSEC;"],
    ["has a signature after it", `${END}SIGNATURE;\nabc\nENDSEC;\n`],
    ["has lower-case words", "endsec;\nend-iso-10303-21;"],
    ["ends in quoted text that holds the closing words", `#90001=IFCLABEL('don''t; ENDSEC; END-ISO-10303-21;');\n${END}`],
    ["has an apostrophe that is part of a letter code", `#90001=IFCLABEL('abc\\S\\'def');\n${END}`],
    ["has quoted text that ends in a path", `#90001=IFCLABEL('D:\\S\\');\n${END}`],
    ["has quoted text that looks like an object on its own line", `#90001=IFCLABEL('a\n#5=IFCB(''x'');');\n${END}`],
    ["has very long quoted text with something like an object in it", `#90001=IFCLABEL('${"a".repeat(70_000)}\n#5=IFCB(');\n#90002=IFCWALL();\n${END}`],
    ["ends with one very long object", `#90001=IFCPOLYLOOP((${"#1,".repeat(50_000)}#1));\n${END}`],
    ["has a second data section", `ENDSEC;\nDATA('B',('IFC4'));\n#90001=IFCWALL();\n${END}`],
  ])("is whole when it %s", async (_name, end) => {
    expect(await cutOff(file + end)).toBe(false);
  });

  it("is whole when it is written on one line, with either line ending or indented", async () => {
    for (const between of [" ", "\r\n", "\n   ", ""]) expect(await cutOff((file + END).replaceAll("\n", between))).toBe(false);
  });

  it.each([
    ["between two objects", ""],
    ["inside an object", "#90001=IFCWALL('abc',#2"],
    ["inside quoted text", "#90001=IFCLABEL('abc"],
    ["just after the closing words in quoted text", "#90001=IFCLABEL('see; ENDSEC;"],
    ["just after both closing lines in quoted text", "#90001=IFCLABEL('see;\nENDSEC;\nEND-ISO-10303-21;"],
    ["inside a comment that holds the closing words", "/* then ; ENDSEC;"],
    ["inside the closing word", "ENDSE"],
    ["before its semicolon", "ENDSEC"],
    ["inside a very long object", `#90001=IFCPOLYLOOP((${"#1,".repeat(50_000)}`],
  ])("is cut off %s", async (_name, end) => {
    expect(await cutOff(file + end)).toBe(true);
  });
});

it("is cut off anywhere in the header, just after it, or in an empty data section", async () => {
  for (let at = "ISO-10303-21;".length; at <= HEADER.length; at += 7) expect(await cutOff(HEADER.slice(0, at))).toBe(true);
  expect(await cutOff(HEADER)).toBe(true);
  expect(await cutOff(`${HEADER}DATA;\n`)).toBe(true);
  expect(await cutOff(`${HEADER}DATA;\n${END}`)).toBe(false);
});

it("judges a file with comments or blank lines before its first word", async () => {
  for (const before of ["\n\n", "/* a * b */\n/**/ ", "\uFEFF"]) {
    expect(await cutOff(before + body(3) + END)).toBe(false);
    expect(await cutOff(before + body(3))).toBe(true);
  }
});

it("doesn't judge a file that isn't IFC text", async () => {
  for (const text of ["", "not an IFC file", "PK\u0003\u0004 zipped", "<?xml version='1.0'?><ifcXML/>"]) expect(await cutOff(text)).toBe(false);
});

it("reads the two ends of a file, however odd, without slowing down", async () => {
  const started = performance.now();
  for (const odd of ["\n", " ", ";", "'", "#1", "/*", "\n#", "ENDSEC;", "; "]) await cutOff(body(3) + odd.repeat(1_000_000 / odd.length));
  await cutOff(`${"/**/ ".repeat(800)}x`);
  expect(performance.now() - started).toBeLessThan(2000);
});
