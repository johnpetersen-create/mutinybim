// SPDX-License-Identifier: Apache-2.0
/**
 * Check the model's IFC export against IDS files, the way a client's BIM
 * manager would hand them over.
 *
 * `ifc.checkIds` runs the same IFC writer as an export, reads the file back
 * and checks it against one buildingSMART IDS 1.0 document, given as text (a
 * script can't open files). It answers pass, fail or not checked, and names
 * each failing element by its GlobalId and by the model element it came from.
 *
 * It checks one IFC4X3_ADD2 specification with rooted-entity applicability
 * (including numeric minOccurs/maxOccurs) and Name, text property,
 * classification, material, or partOf facets using literal values or supported
 * XSD restrictions (enumeration, anchored pattern, numeric bounds, length).
 * Unsupported XSD facets (such as fractionDigits) are "not_checked" with the
 * reason, never a pass.
 *
 * On a model with walls or openings the script checks the existing doors
 * without edits, using the checks printed on Showcase sheet G-944.
 * On an empty model it creates a sample level, wall and two doors and checks
 * property, Name, partOf, classification, xs:pattern, and an unsupported facet.
 * Run with npm run example -- ifc-check-ids or add --showcase to check G-944.
 */
import { building, defineScript, ifc, units } from "@permitzip/bim-script";

/** One IDS 1.0 document with one door specification and the requirement given. */
function doorIds(name: string, requirement: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>${name}</title></info>
  <specifications>
    <specification name="${name}" ifcVersion="IFC4X3_ADD2">
      <applicability minOccurs="1" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
      </applicability>
      <requirements>${requirement}</requirements>
    </specification>
  </specifications>
</ids>`;
}

function propertyIds(name: string, set: string, key: string, value: string): string {
  return doorIds(name, `<property dataType="IFCLABEL">
    <propertySet><simpleValue>${set}</simpleValue></propertySet>
    <baseName><simpleValue>${key}</simpleValue></baseName>
    <value><simpleValue>${value}</simpleValue></value>
  </property>`);
}
const ORIENTATION = propertyIds("Every door records which way it opens", "MutinyBIM_Placement", "OpensToward", "+Y");
const EXISTING = propertyIds("Every door is existing work", "MutinyBIM_Organization", "Status", "EXISTING");
const NEW_WORK = propertyIds("Every door is new work", "MutinyBIM_Organization", "Status", "NEW");
const NAMED_D1 = doorIds("Every door is named D-1", `
        <attribute>
          <name><simpleValue>Name</simpleValue></name>
          <value><simpleValue>D-1</simpleValue></value>
        </attribute>`);
const IN_STOREY = doorIds("Every door sits in a storey", `
        <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
          <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
        </partOf>`);
const HAS_MATERIAL = doorIds("Every door carries a material", "<material/>");
const CLASSIFIED = doorIds("Every door is classified", `
        <classification>
          <system><simpleValue>Uniclass 2015</simpleValue></system>
        </classification>`);
const PATTERN_NAME = doorIds("Every door name matches a pattern", `
        <attribute>
          <name><simpleValue>Name</simpleValue></name>
          <value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:string"><xs:pattern value="D-[0-9]+"/></xs:restriction></value>
        </attribute>`);
const UNSUPPORTED_FACET = doorIds("Unsupported XSD fractionDigits facet", `
        <attribute>
          <name><simpleValue>Name</simpleValue></name>
          <value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:decimal"><xs:fractionDigits value="2"/></xs:restriction></value>
        </attribute>`);

export default defineScript({
  kind: "layout",
  // It checks the file an export of the whole model writes.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const sample = ctx.model.ofKind("wall").length === 0 && ctx.model.ofKind("opening").length === 0;
    if (sample) {
      ctx.note({ publicNote: "Added a sample level, wall and two doors for IDS checks." });
      const mm = units.mm;
      const level = building.level(ctx, { name: "IDS check", elevation: mm(0) });
      const wall = building.wall(ctx, { level, from: { x: mm(0), y: mm(0) }, to: { x: mm(6000), y: mm(0) }, thickness: mm(150), height: mm(2700) });
      building.door(ctx, { wall, along: mm(1500), width: mm(914), height: mm(2134), mark: "D-1" });
      building.door(ctx, { wall, along: mm(4500), width: mm(914), height: mm(2134), mark: "D-2" });
    }

    // Every document uses the same IFC export. No edits between checks.
    const checks = sample
      ? [["New work", NEW_WORK], ["In storey", IN_STOREY], ["Named D-1", NAMED_D1], ["Classified", CLASSIFIED], ["Name pattern", PATTERN_NAME], ["Unsupported facet", UNSUPPORTED_FACET]] as const
      : [["Opens toward +Y", ORIENTATION], ["Existing work", EXISTING], ["In storey", IN_STOREY], ["Has material", HAS_MATERIAL], ["Classified", CLASSIFIED], ["Name pattern", PATTERN_NAME], ["Unsupported facet", UNSUPPORTED_FACET]] as const;
    for (const [name, ids] of checks) {
      const result = ifc.checkIds(ctx, ids);
      const spec = result.specs[0];
      ctx.report(name, spec
        ? { status: spec.status, doors: spec.applicable, passed: spec.passed, failed: spec.failed.map((f) => `${f.elementId ?? f.globalId}: ${f.reason}`) }
        : { status: result.status, reason: result.reason });
    }
    ctx.label(sample ? "Check two sample doors against IDS files" : "Check the model’s doors against IDS files");
  },
});
