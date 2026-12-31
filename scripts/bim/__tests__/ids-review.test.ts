/** @jest-environment node */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readStep, rootedEntities } from "@permitzip/bim-ifc";
import { prepareIdsCheck, readIfcForIds, checkIdsOnIfc } from "@permitzip/bim-ifc/ids-check";
import { checkPinnedIfcIds, MAX_PINNED_IDS_BYTES } from "../ifc-ids-check";
import { issueSyntheticIfc } from "./ids-fixtures/issued-example";

const ids = readFileSync(join(__dirname, "ids-fixtures", "door-name.ids"));
const encode = (text: string) => new TextEncoder().encode(text);
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const pinsOf = (ifc: Uint8Array, requirement: Uint8Array) => ({ ifcSha256: digest(ifc), idsSha256: digest(requirement) });
const check = (ifc: Uint8Array, requirement = ids as Uint8Array) => checkPinnedIfcIds(ifc, requirement, pinsOf(ifc, requirement));

it("checks a user-authored Name rule on the actual issued IFC and matches the exact decoded string", () => {
  const issued = issueSyntheticIfc(["Entrée & Est", "Other Door"]);
  const receipt = check(issued.bytes);
  expect(receipt).toMatchObject({
    profile: "ids-1.0-ifc-door/v2", status: "fail", pins: pinsOf(issued.bytes, ids), ifcSchema: "IFC4X3_ADD2",
    rule: { identifier: "example-door-name", expected: "Entrée & Est" }, checked: 2, passed: 1, failed: 1,
    findings: [{ globalId: issued.report.globalIds["door-1"], reason: "different-name" }],
  });
  expect(check(issueSyntheticIfc(["Entrée & Est"]).bytes)).toMatchObject({ status: "pass", checked: 1, passed: 1, failed: 0, findings: [] });
  expect(check(issueSyntheticIfc([]).bytes)).toMatchObject({ status: "fail", checked: 0, failed: 0, reason: "no-required-objects" });
});

it("keeps a checked rule independent of the XML buffer and counts all failures across files", () => {
  const xml = Uint8Array.from(ids);
  const prepared = prepareIdsCheck(xml, { findingsLimit: 1 });
  if ("status" in prepared) throw new Error(prepared.reason);
  xml.fill(0);
  const one = readIfcForIds(issueSyntheticIfc(["Entrée & Est"]).bytes);
  const two = readIfcForIds(issueSyntheticIfc(["Other Door", "Another Door"]).bytes);
  if ("status" in one || "status" in two) throw new Error("Expected two readable files");
  expect(prepared.check(one)).toMatchObject({ status: "pass", checked: 1 });
  const result = prepared.check(two);
  expect(result).toMatchObject({ status: "fail", checked: 2, failed: 2 });
  if (result.status !== "fail") throw new Error("Expected failures");
  expect(result.findings).toHaveLength(1);
  expect(prepared.check(one)).toMatchObject({ status: "pass", checked: 1 });
});

it("refuses a conflicting IDS encoding even when the UTF-8 bytes and both pins match", () => {
  const { bytes } = issueSyntheticIfc(["Entrée & Est"]);
  const xml = ids.toString("utf8");
  const declaration = '<?xml version="1.0" encoding="UTF-8"?>';
  expect(xml.startsWith(declaration)).toBe(true);
  for (const encoding of ["ISO-8859-1", "UTF-16"]) {
    const conflicting = encode(xml.replace(declaration, `<?xml version="1.0" encoding="${encoding}"?>`));
    expect(check(bytes, conflicting)).toMatchObject({
      status: "not-checked", code: "unsupported-ids", pins: pinsOf(bytes, conflicting),
    });
  }
});

it("accepts UTF-8 IDS XML with an omitted declaration, omitted encoding or mixed-case encoding", () => {
  const { bytes } = issueSyntheticIfc(["Entrée & Est"]);
  const xml = ids.toString("utf8");
  const declaration = '<?xml version="1.0" encoding="UTF-8"?>';
  expect(xml.startsWith(declaration)).toBe(true);
  for (const replacement of ["", '<?xml version="1.0"?>', '<?xml version="1.0" encoding="uTf-8"?>']) {
    const supported = encode(xml.replace(declaration, replacement));
    expect(check(bytes, supported)).toMatchObject({
      status: "pass", checked: 1, passed: 1, rule: { expected: "Entrée & Est" }, pins: pinsOf(bytes, supported),
    });
  }
});

it("checks both recorded pins before interpreting either input", () => {
  const { bytes } = issueSyntheticIfc(["Entrée & Est"]);
  const pins = pinsOf(bytes, ids);
  expect(checkPinnedIfcIds(encode("incomplete STEP"), ids, pins)).toMatchObject({ status: "not-checked", code: "pin-mismatch", reason: expect.stringContaining("IFC bytes") });
  expect(checkPinnedIfcIds(bytes, encode("<bad>"), pins)).toMatchObject({ status: "not-checked", code: "pin-mismatch", reason: expect.stringContaining("IDS bytes") });
  expect(check(bytes, new Uint8Array(MAX_PINNED_IDS_BYTES + 1))).toMatchObject({ status: "not-checked", code: "input-limit" });
});

it("doesn't silently pass extra specifications, different cardinality, or unsupported rules", () => {
  const { bytes } = issueSyntheticIfc(["Entrée & Est"]);
  const text = ids.toString("utf8");
  const inside = /<specification .*?<\/specification>/s.exec(text)?.[0];
  if (!inside) throw new Error("expected a single authored specification");
  for (const outside of [
    text.replace("</specifications>", `${inside}</specifications>`),
    text.replace('<attribute cardinality="required">', '<attribute cardinality="invalid">'),
    text.replace('minOccurs="1"', 'minOccurs="-1"'),
    text.replace("<simpleValue>Name</simpleValue>", "<simpleValue>Description</simpleValue>"),
    text.replace("<simpleValue>IFCDOOR</simpleValue>", "<simpleValue>IFCCARTESIANPOINT</simpleValue>"),
    text.replace("IDS/1.0/ids.xsd", "IDS/0.9/ids.xsd"),
    text.replace("<value>", '<value xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:restriction base="xs:string"><xs:whiteSpace value="collapse"/></xs:restriction>').replace("<simpleValue>Entrée &amp; Est</simpleValue>", ""),
    text.replace("<ids ", '<!DOCTYPE ids SYSTEM "https://example.invalid/never-load.dtd"><ids '),
  ]) expect(check(bytes, encode(outside))).toMatchObject({ status: "not-checked", code: "unsupported-ids" });
  expect(check(bytes, encode('<ids xmlns="http://standards.buildingsmart.org/IDS">'))).toMatchObject({ status: "not-checked", code: "unreadable-ids" });
  // Supported XSD pattern restriction and optional/numeric applicability cardinality evaluate cleanly
  const patternIds = text.replace("<simpleValue>Entrée &amp; Est</simpleValue>", '<xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:string"><xs:pattern value="Entrée &amp; .*"/></xs:restriction>');
  expect(check(bytes, encode(patternIds))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
  expect(check(issueSyntheticIfc([]).bytes, encode(text.replace('minOccurs="1"', 'minOccurs="0"')))).toMatchObject({ status: "pass", checked: 0, passed: 0 });
});

it("distinguishes a missing Name from an unreadable or ambiguous STEP record", () => {
  const { text } = issueSyntheticIfc(["Entrée & Est"]);
  const door = /^(#\d+=IFCDOOR\(.*;)/m.exec(text)?.[1];
  if (!door) throw new Error("expected a door occurrence");
  const blank = door.replace(/(IFCDOOR\('[^']+',[^,]+,)'[^']+'/u, "$1$");
  expect(blank).not.toBe(door);
  expect(check(encode(text.replace(door, () => blank)))).toMatchObject({ status: "fail", checked: 1, findings: [{ reason: "missing-name" }] });
  expect(check(encode(text.replace(door, () => `${door}\n${door}`)))).toMatchObject({ status: "not-checked", code: "unreadable-ifc" });
  expect(check(encode(text.replace(door, () => `${door}\n${door.replace(/^#\d+/, "#99900")}`)))).toMatchObject({ status: "not-checked", code: "unreadable-ifc", reason: expect.stringContaining("GlobalId") });
  expect(check(encode(text.replace("FILE_SCHEMA(('IFC4X3_ADD2'))", "FILE_SCHEMA(('IFC4'))")))).toMatchObject({ status: "not-checked", code: "unsupported-ifc" });
});

it("counts a repeated GlobalId only on entities that carry one", () => {
  const issued = issueSyntheticIfc(["Entrée & Est"]);
  const globalId = issued.report.globalIds["door-0"];
  if (!globalId) throw new Error("expected the door's GlobalId");
  const add = (record: string) => encode(issued.text.replace(/^(#\d+=IFCDOOR\(.*;)$/m, (door) => `${door}\n${record}`));
  // IfcMaterial starts with its Name, not a GlobalId, so a material named like the door is not a second door id.
  expect(check(add(`#99910=IFCMATERIAL('${globalId}',$,$);`))).toMatchObject({ status: "pass", checked: 1, failed: 0 });
  const material = add(`#99910=IFCMATERIAL('${globalId}',$,$);`);
  const named = rootedEntities(readStep(new TextDecoder().decode(material))).filter((item) => item.globalId === globalId);
  expect(named.map((item) => item.type)).toEqual(["IFCDOOR"]);
  // A property set is an IfcRoot entity: the same GlobalId there makes the door ambiguous.
  expect(check(add(`#99911=IFCPROPERTYSET('${globalId}',$,'Pset_Other',$,());`))).toMatchObject({ status: "not-checked", code: "unreadable-ifc", reason: expect.stringContaining("GlobalId") });
});

it("validates dropped geometry, including duplicate STEP ids, while checking just the door properties", () => {
  const { text } = issueSyntheticIfc(["Entrée & Est"]);
  const add = (record: string) => check(encode(text.replace("DATA;", () => "DATA;\n" + record + "\n")));
  const point = "#99910=IFCCARTESIANPOINT((1.,2.,3.));";
  expect(add(point)).toMatchObject({ status: "pass", checked: 1 });
  for (const bad of [point + point, "#99910=IFCCARTESIANPOINT((1.,2.,3.);", "#99910=IFCDIRECTION((.BAD));"]) {
    expect(add(bad)).toMatchObject({ status: "not-checked", code: "unreadable-ifc" });
  }
});

it("refuses a second exchange or a repeated schema even when the matching door and both file pins are valid", () => {
  const { text } = issueSyntheticIfc(["Entrée & Est"]);
  const other = issueSyntheticIfc(["Wrong name"]).text;
  const header = "FILE_SCHEMA(('IFC4X3_ADD2'));";
  expect(text).toContain(header);
  for (const ambiguous of [
    text + other,
    text.replace(header, header + header),
    text.replace(header, "FILE_SCHEMA(('IFC4'));" + header),
  ]) expect(check(encode(ambiguous))).toMatchObject({ status: "not-checked", code: "unreadable-ifc" });
  expect(() => readStep(text + "unfinished", true)).toThrow("unterminated statement");
  expect(readStep(text + other)).toEqual(readStep(text));
  expect(check(encode(text + " \r\n"))).toMatchObject({ status: "pass", checked: 1 });
});

it("counts every failure but keeps a bounded GlobalId sample", () => {
  const { bytes } = issueSyntheticIfc(Array.from({ length: 22 }, (_, i) => `Door ${i + 1}`));
  const receipt = check(bytes);
  expect(receipt).toMatchObject({ status: "fail", checked: 22, failed: 22, passed: 0 });
  if (receipt.status === "not-checked") throw new Error(receipt.reason);
  expect(receipt.findings).toHaveLength(20);
});

it("does not skip a door before DATA or in a preceding named section", () => {
  const { text } = issueSyntheticIfc(["Entrée & Est", "Other Door"]);
  const other = /^#\d+=IFCDOOR\(.*'Other Door'.*;$/m.exec(text)?.[0];
  if (!other) throw new Error("expected a nonmatching door");
  const remaining = text.replace(other, "");
  const named = remaining.replace("DATA;", () => "DATA('first',('IFC4X3_ADD2'));\n" + other + "\nENDSEC;\nDATA;");
  for (const malformed of [
    named,
    remaining.replace("DATA;", () => other + "\nDATA;"),
    remaining.replace("HEADER;", ""),
    remaining.replace("ENDSEC;", ""),
  ]) expect(check(encode(malformed))).toMatchObject({ status: "not-checked", code: "unreadable-ifc" });
  expect(readStep(named)).toEqual(readStep(remaining));
  const commented = remaining.replace("DATA;", "/* DATA; ENDSEC; */ DATA;");
  expect(check(encode(commented))).toMatchObject({ status: "pass", checked: 1 });
});

it("accepts only complete supported STEP escapes when comparing pinned door names", () => {
  const { text } = issueSyntheticIfc(["Entrée & Est"]);
  const withEscape = (escape: string) => text.replace(/(IFCDOOR\('[^']+',[^,]+,)'[^']+'/u,
    (_, start: string) => start + "'Entr" + escape + "e & Est'");
  // `\X\hh` and `\S\c` are ISO 10303-21 Latin-1 escapes the shared reader decodes: `\S\i` is é.
  for (const escape of ["\\X2\\00E9\\X0\\", "\\X4\\000000E9\\X0\\", "\\X\\E9", "\\S\\i"]) {
    expect(check(encode(withEscape(escape)))).toMatchObject({ status: "pass", checked: 1 });
  }
  for (const bad of ["\\X2\\E9\\X0\\", "\\X2\\0E9Z\\X0\\", "\\X4\\0000E9\\X0\\", "\\X4\\00000E9Z\\X0\\",
    "\\X2\\\\X0\\", "\\X2\\D800\\X0\\", "\\X4\\0000D800\\X0\\", "\\X\\G"]) {
    expect(check(encode(withEscape(bad)))).toMatchObject({ status: "not-checked", code: "unreadable-ifc" });
  }
  expect(readStep(withEscape("\\X2\\E9\\X0\\"))).toEqual(readStep(text));
});

describe("a literal text property requirement", () => {
  const statusIds = readFileSync(join(__dirname, "ids-fixtures", "door-status.ids"));
  const checkStatus = (ifc: Uint8Array, requirement: Uint8Array = statusIds) => checkPinnedIfcIds(ifc, requirement, pinsOf(ifc, requirement));
  /** The Status property record attached to one door occurrence in the issued text. */
  const statusLineOf = (text: string, globalId: string) => {
    const door = new RegExp(`^#(\\d+)=IFCDOOR\\('${globalId}'`, "m").exec(text)?.[1];
    const set = new RegExp(`^#\\d+=IFCRELDEFINESBYPROPERTIES\\([^;]*\\(#${door}\\),#(\\d+)\\);`, "m").exec(text)?.[1];
    const members = new RegExp(`^#${set}=IFCPROPERTYSET\\([^;]*\\(([^)]*)\\)\\);`, "m").exec(text)?.[1]?.split(",") ?? [];
    const line = members.map((id) => new RegExp(`^${id}=IFCPROPERTYSINGLEVALUE\\('Status',.*;$`, "m").exec(text)?.[0]).find(Boolean);
    if (!door || !set || !line) throw new Error("expected a Status property on the door occurrence");
    return { door, set, line };
  };
  const withRecords = (text: string, records: string) => text.replace(/ENDSEC;\s*END-ISO-10303-21;\s*$/, `${records}\nENDSEC;\nEND-ISO-10303-21;\n`);
  /** A door type carrying its own Status, assigned to one door. */
  const typed = (door: string, status: string) => [
    `#99901=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('${status}'),$);`,
    "#99902=IFCPROPERTYSET('1AAAAAAAAAAAAAAAAAAAA1',$,'MutinyBIM_Organization',$,(#99901));",
    "#99903=IFCDOORTYPE('1AAAAAAAAAAAAAAAAAAAA2',$,'Synthetic door type',$,$,(#99902),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);",
    `#99904=IFCRELDEFINESBYTYPE('1AAAAAAAAAAAAAAAAAAAA3',$,$,$,(#${door}),#99903);`,
  ].join("\n");

  it("passes when every issued door carries the exact typed value and names each failing door otherwise", () => {
    const issued = issueSyntheticIfc(["Entrée & Est", "Other Door"]);
    expect(checkStatus(issued.bytes)).toMatchObject({
      profile: "ids-1.0-ifc-door/v2", status: "pass", checked: 2, passed: 2, failed: 0, findings: [],
      rule: { facet: "property", identifier: "example-door-status", propertySet: "MutinyBIM_Organization", baseName: "Status", dataType: "IFCLABEL", expected: "NEW" },
    });
    const first = issued.report.globalIds["door-0"]!;
    const second = issued.report.globalIds["door-1"]!;
    const { line } = statusLineOf(issued.text, first);
    const otherLine = statusLineOf(issued.text, second).line;
    const cases: [string, string][] = [
      [line.replace("IFCLABEL('NEW')", "IFCLABEL('new')"), "different-value"],
      [line.replace("IFCLABEL('NEW')", "IFCTEXT('NEW')"), "different-data-type"],
      [line.replace("IFCLABEL('NEW')", "$"), "missing-property"],
      [line.replace("('Status'", "('Status note'"), "missing-property"],
    ];
    for (const [changed, reason] of cases) {
      expect(checkStatus(encode(issued.text.replace(line, () => changed)))).toMatchObject({
        status: "fail", checked: 2, passed: 1, failed: 1, findings: [{ globalId: first, reason }],
      });
    }
    const bothChanged = issued.text.replace(line, () => line.replace("'NEW'", "'EXISTING'")).replace(otherLine, () => otherLine.replace("'NEW'", "'EXISTING'"));
    expect(checkStatus(encode(bothChanged))).toMatchObject({
      status: "fail", failed: 2, findings: [{ globalId: first, reason: "different-value" }, { globalId: second, reason: "different-value" }],
    });
    expect(checkStatus(issueSyntheticIfc([]).bytes)).toMatchObject({ status: "fail", checked: 0, reason: "no-required-objects" });
  });

  it("reads a value from the door's type only when the occurrence doesn't have the property", () => {
    const issued = issueSyntheticIfc(["Entrée & Est"]);
    const { door, line } = statusLineOf(issued.text, issued.report.globalIds["door-0"]!);
    const withoutOwn = issued.text.replace(line, () => line.replace("('Status'", "('Status note'"));
    expect(checkStatus(encode(withRecords(withoutOwn, typed(door, "NEW"))))).toMatchObject({ status: "pass", checked: 1 });
    expect(checkStatus(encode(withRecords(withoutOwn, typed(door, "EXISTING"))))).toMatchObject({ status: "fail", findings: [{ reason: "different-value" }] });
    expect(checkStatus(encode(withRecords(issued.text, typed(door, "EXISTING"))))).toMatchObject({ status: "pass", checked: 1 });
  });

  it("does not pass by inheriting from a type through broken occurrence evidence", () => {
    const issued = issueSyntheticIfc(["Entrée & Est"]);
    const { door, line } = statusLineOf(issued.text, issued.report.globalIds["door-0"]!);
    const missingProperty = issued.text.replace(line, "");
    const missingSet = withRecords(issued.text, `#99906=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAAAA5',$,$,$,(#${door}),#99905);`);
    for (const broken of [missingProperty, missingSet]) {
      expect(checkStatus(encode(withRecords(broken, typed(door, "NEW"))))).toMatchObject({
        status: "not-checked", code: "unsupported-ifc",
      });
    }
  });

  it("refuses property rules and IFC data it can't read without guessing", () => {
    const { bytes, text, report } = issueSyntheticIfc(["Entrée & Est"]);
    const source = statusIds.toString("utf8");
    for (const outside of [
      source.replace(' dataType="IFCLABEL"', ""),
      source.replace('dataType="IFCLABEL"', 'dataType="IFCREAL"'),
      source.replace('cardinality="required">', 'cardinality="maybe">'),
      source.replace("<property dataType", '<property uri="https://identifier.buildingsmart.org/uri/example" dataType'),
      source.replace("<value><simpleValue>NEW</simpleValue></value>", ""),
      source.replace("<value><simpleValue>NEW</simpleValue></value>", '<value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:decimal"><xs:fractionDigits value="2"/></xs:restriction></value>'),
      source.replace("</property>", "</property><attribute><name><simpleValue>Description</simpleValue></name><value><simpleValue>Entrée</simpleValue></value></attribute>"),
    ]) expect(checkStatus(bytes, encode(outside))).toMatchObject({ status: "not-checked", code: "unsupported-ids" });
    const enumIds = source.replace("<value><simpleValue>NEW</simpleValue></value>", '<value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:string"><xs:enumeration value="NEW"/><xs:enumeration value="EXISTING"/></xs:restriction></value>');
    expect(checkStatus(bytes, encode(enumIds))).toMatchObject({ status: "pass", checked: 1, passed: 1 });

    const { door, set, line } = statusLineOf(text, report.globalIds["door-0"]!);
    const property = /^#(\d+)/.exec(line)?.[1];
    const twice = withRecords(text, [
      `#99905=IFCPROPERTYSET('1AAAAAAAAAAAAAAAAAAAA4',$,'MutinyBIM_Organization',$,(#${property}));`,
      `#99906=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAAAA5',$,$,$,(#${door}),#99905);`,
    ].join("\n"));
    expect(set).not.toBe("99905");
    expect(checkStatus(encode(twice))).toMatchObject({ status: "not-checked", code: "unsupported-ifc", reason: expect.stringContaining("two property sets") });
    const enumerated = line.replace("IFCPROPERTYSINGLEVALUE(", "IFCPROPERTYENUMERATEDVALUE(").replace("IFCLABEL('NEW')", "(IFCLABEL('NEW'))");
    expect(checkStatus(encode(text.replace(line, () => enumerated)))).toMatchObject({ status: "not-checked", code: "unsupported-ifc", reason: expect.stringContaining("single value") });
  });
});

it("shares a parsed IFC across requirements without sharing answers or finding limits", () => {
  const issued = issueSyntheticIfc(["Entrée & Est", "Other Door"]);
  const file = readIfcForIds(issued.bytes);
  if ("status" in file) throw Error(file.reason);
  const other = ids.toString("utf8").replace(">Entrée &amp; Est<", ">Other Door<");
  expect(checkIdsOnIfc(file, ids, { findingsLimit: 0 })).toMatchObject({ failed: 1, findings: [] });
  expect(checkIdsOnIfc(file, other)).toMatchObject({ failed: 1, findings: [{ globalId: issued.report.globalIds["door-0"] }] });
  expect(checkIdsOnIfc(file, ids)).toMatchObject({ failed: 1, findings: [{ globalId: issued.report.globalIds["door-1"] }] });
});
