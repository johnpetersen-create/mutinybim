import assert from "node:assert/strict";
import { test } from "node:test";
import { readStep } from "@permitzip/bim-ifc";
import { checkIfcIntegrity } from "./check-integrity.mts";
import { exportFixture } from "./fixture.mts";

const fixture = exportFixture();
const source = fixture.text;
const parsed = readStep(source);
const invalidTarget = 99999;
const check = (text: string) => checkIfcIntegrity(Buffer.from(text));

function actualGuid(nativeId: "wall" | "door"): string {
  const guid = fixture.report.globalIds[nativeId];
  assert.ok(guid);
  return guid;
}

function instanceOf(type: string) {
  const entity = [...parsed.entities.values()].find((candidate) => candidate.type === type);
  assert.ok(entity, "export fixture needs " + type);
  return entity;
}

function patchInstance(id: number, patch: (line: string) => string) {
  const line = new RegExp("^#" + id + "=.*;\\r?$", "m");
  assert.ok(line.test(source));
  return source.replace(line, patch);
}

function changeData(text: string, transform: (lines: string[]) => string[]) {
  // Synthetic exporter output is one instance per line. This acts on that fixture only.
  const data = /(^DATA;\r?\n)([\s\S]*?)(^ENDSEC;)/m;
  assert.ok(data.test(text));
  return text.replace(data, (_: string, start: string, lines: string, end: string) =>
    start + transform(lines.trimEnd().split(/\r?\n/)).join("\n") + "\n" + end);
}

function renumber(text: string) {
  return changeData(text, (lines) => lines.reverse().map((line) =>
    line.replace(/'(?:''|[^'])*'|#([0-9]+)/g, (token, handle: string | undefined) =>
      handle === undefined ? token : "#" + (17 + 3 * Number(handle)))));
}

test("passes a real MutinyBIM export and checks project, occurrences and relationships", () => {
  const result = check(source);
  assert.ok(result.pass);
  assert.equal(result.schema, "IFC4X3_ADD2");
  assert.equal(result.entities, parsed.entities.size);
  assert.ok(result.rootedEntities >= 5);
  assert.deepEqual(result.invalidGlobalIds, []);
  assert.deepEqual(result.duplicateGlobalIds, []);
  assert.deepEqual(result.missingStepTargets, []);
});

test("identifies the same object and relationship GlobalIds after local handles change", () => {
  const changed = renumber(source);
  assert.notEqual(changed, source);
  assert.notDeepEqual([...readStep(changed).entities.keys()], [...parsed.entities.keys()]);
  const before = check(source);
  const after = check(changed);
  assert.ok(after.pass);
  assert.equal(after.entities, before.entities);
  assert.equal(after.rootedEntities, before.rootedEntities);
  assert.notEqual(after.ifcSha256, before.ifcSha256);

  const wall = actualGuid("wall");
  const duplicate = source.replace("'" + actualGuid("door") + "'", "'" + wall + "'");
  const defect = check(renumber(duplicate));
  assert.equal(defect.pass, false);
  assert.deepEqual(defect.duplicateGlobalIds.map(({ globalId }) => globalId), [wall]);
  assert.deepEqual(defect.missingStepTargets, []);
});

test("detects one duplicate GlobalId across an occurrence and relationship without any dangling reference", () => {
  const wall = actualGuid("wall");
  const rel = instanceOf("IFCRELFILLSELEMENT");
  const relGuid = rel.args[0];
  assert.ok(relGuid?.kind === "string");
  const result = check(patchInstance(rel.id, (line) => line.replace("'" + relGuid.value + "'", "'" + wall + "'")));
  assert.equal(result.pass, false);
  assert.equal(result.duplicateGlobalIds.length, 1);
  assert.equal(result.duplicateGlobalIds[0]!.globalId, wall);
  assert.deepEqual(new Set(result.duplicateGlobalIds[0]!.occurrences.map(({ type }) => type)),
    new Set(["IFCWALL", "IFCRELFILLSELEMENT"]));
  assert.deepEqual(result.invalidGlobalIds, []);
  assert.deepEqual(result.missingStepTargets, []);
});

test("does not mistake a GUID-shaped material name for an IfcRoot identity", () => {
  const changed = changeData(source, (lines) => [...lines, "#99990=IFCMATERIAL('" + actualGuid("wall") + "',$,$);"]);
  assert.ok(check(changed).pass);
  assert.equal(check(changed).rootedEntities, check(source).rootedEntities);
});

test("invalid GlobalId on a relationship does not disappear from the check", () => {
  const rel = instanceOf("IFCRELFILLSELEMENT");
  const relGuid = rel.args[0];
  assert.ok(relGuid?.kind === "string");
  const result = check(patchInstance(rel.id, (line) => line.replace("'" + relGuid.value + "'", "$")));
  assert.equal(result.pass, false);
  assert.deepEqual(result.invalidGlobalIds, [{ stepId: rel.id, type: rel.type }]);
  assert.deepEqual(result.duplicateGlobalIds, []);
  assert.deepEqual(result.missingStepTargets, []);
});

test("detects dangling STEP references without a duplicate or invalid GlobalId", () => {
  const rel = instanceOf("IFCRELFILLSELEMENT");
  const door = rel.args[5];
  assert.ok(door?.kind === "ref");
  assert.ok(!parsed.entities.has(invalidTarget));
  const result = check(patchInstance(rel.id, (line) => line.replace(new RegExp("#" + door.id + "\\)"), "#" + invalidTarget + ")")));
  assert.equal(result.pass, false);
  assert.deepEqual(result.missingStepTargets, [invalidTarget]);
  assert.deepEqual(result.duplicateGlobalIds, []);
  assert.deepEqual(result.invalidGlobalIds, []);
});

test("walks property references inside typed aggregate values", () => {
  const rel = instanceOf("IFCRELDEFINESBYPROPERTIES");
  const set = rel.args[5];
  assert.ok(set?.kind === "ref");
  const normal = new RegExp("#" + set.id + "\\)");
  const wrap = (refs: string) => patchInstance(rel.id, (line) => {
    assert.ok(normal.test(line));
    return line.replace(normal, "IFCPROPERTYSETDEFINITIONSET((" + refs + ")))");
  });
  assert.ok(check(wrap("#" + set.id)).pass);
  const result = check(wrap("#" + set.id + ",#" + invalidTarget));
  assert.equal(result.pass, false);
  assert.deepEqual(result.missingStepTargets, [invalidTarget]);
  assert.deepEqual(result.duplicateGlobalIds, []);
  assert.deepEqual(result.invalidGlobalIds, []);
});

test("understands multiline statements, comments and quoted semicolons without reading them as entity references", () => {
  const withComment = changeData(source, (lines) => [
    "/* #99999=IFCWALL($); */",
    ...lines,
    "#99990=IFCMATERIAL(",
    "'Example''s material; #99999',",
    "$,$",
    ");",
  ]);
  assert.ok(check(withComment).pass);
});

test("does not pass a file with no applicable GUID-bearing instances or the wrong schema", () => {
  assert.throws(() => check(changeData(source, () => ["#1=IFCCARTESIANPOINT((0.,0.,0.));"])), /No IfcRoot/);
  assert.throws(() => check(source.replace("'IFC4X3_ADD2'", "'IFC4'")), /IFC4X3_ADD2/);
});

test("refuses malformed or unsupported evidence rather than skipping records", () => {
  assert.throws(() => check(changeData(source, (lines) => [...lines, lines[0]!])), /duplicate STEP instance/);
  assert.throws(() => check(changeData(source, (lines) => [...lines, "unknown text;"])), /expected ENDSEC/);
  assert.throws(() => check(changeData(source, (lines) => [...lines, "#99990=IFCUNKNOWNOBJECT();"])), /unknown IFC4X3 entity/);
  assert.throws(() => check(changeData(source, (lines) => [...lines, "#99990=IFCMATERIAL('Extra',$,$) stray;"])), /expected ;/);
  assert.throws(() => check(changeData(source, (lines) => [...lines, "#99990=IFCMATERIAL(IFCLABEL('typed' X),$,$);"])),
    /expected \)/);
  assert.throws(() => check(changeData(source, (lines) => [...lines, "#9007199254740993=IFCMATERIAL('Extra',$,$);"])),
    /invalid local entity number/);
  assert.throws(() => check(source.replace("END-ISO-10303-21;", "")), /expected END-ISO-10303-21/);
  assert.throws(() => check(source + "DATA; #99999=IFCMATERIAL('Hidden',$,$); ENDSEC;"), /unexpected content/);
});
