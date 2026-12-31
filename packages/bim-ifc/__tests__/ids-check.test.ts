/**
 * @jest-environment node
 *
 * #2146 Slices 2 & 3: buildingSMART IDS 1.0 `classification`, `material`, and `partOf` facets
 * (in both requirements and applicability), multi-facet specifications, cycle-safe traversal,
 * real MutinyBIM `exportIfc` round-trip, and fail-closed `OutsideProfile` / `NotCheckable` checks.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc } from "../src";
import { checkIdsOnIfc, checkIfcIds, readIfcForIds } from "../src/ids-check";

installFirstPartyAddOns();

/** Minimal valid IFC4X3_ADD2 STEP file containing the given DATA records. */
function makeStep(records: readonly string[]): string {
  return [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
    "FILE_NAME('synthetic.ifc','2026-12-31T00:00:00',(''),(''),'MutinyBIM','MutinyBIM','');",
    "FILE_SCHEMA(('IFC4X3_ADD2'));",
    "ENDSEC;",
    "DATA;",
    ...records,
    "ENDSEC;",
    "END-ISO-10303-21;",
    "",
  ].join("\n");
}

function makeIds(opts: {
  readonly name?: string;
  readonly ifcVersion?: string;
  readonly applicability: string;
  readonly requirements: string;
}): string {
  const name = opts.name ?? "Test IDS specification";
  const version = opts.ifcVersion ?? "IFC4X3_ADD2";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ids xmlns="http://standards.buildingsmart.org/IDS">',
    `  <info><title>${name}</title></info>`,
    "  <specifications>",
    `    <specification name="${name}" ifcVersion="${version}">`,
    '      <applicability minOccurs="1" maxOccurs="unbounded">',
    `        ${opts.applicability}`,
    "      </applicability>",
    `      <requirements>${opts.requirements}</requirements>`,
    "    </specification>",
    "  </specifications>",
    "</ids>",
    "",
  ].join("\n");
}

const entityApp = (entity: string, predefinedType?: string) =>
  `<entity><name><simpleValue>${entity}</simpleValue></name>${predefinedType ? `<predefinedType><simpleValue>${predefinedType}</simpleValue></predefinedType>` : ""}</entity>`;

const G = {
  proj: "0AAAAAAAAAAAAAAAAAAAA1",
  site: "0AAAAAAAAAAAAAAAAAAAA2",
  bldg: "0AAAAAAAAAAAAAAAAAAAA3",
  st1: "0AAAAAAAAAAAAAAAAAAAA4",
  st2: "0AAAAAAAAAAAAAAAAAAAA5",
  sp1: "0AAAAAAAAAAAAAAAAAAAA6",
  w1: "1AAAAAAAAAAAAAAAAAAAA1",
  w2: "1AAAAAAAAAAAAAAAAAAAA2",
  w3: "1AAAAAAAAAAAAAAAAAAAA3",
  wt1: "1AAAAAAAAAAAAAAAAAAAA4",
  d1: "2AAAAAAAAAAAAAAAAAAAA1",
  d2: "2AAAAAAAAAAAAAAAAAAAA2",
  dt1: "2AAAAAAAAAAAAAAAAAAAA3",
  op1: "2AAAAAAAAAAAAAAAAAAAA4",
  sys1: "3AAAAAAAAAAAAAAAAAAAA1",
  sys2: "3AAAAAAAAAAAAAAAAAAAA2",
  grp1: "3AAAAAAAAAAAAAAAAAAAA3",
  prt1: "3AAAAAAAAAAAAAAAAAAAA4",
  prt2: "3AAAAAAAAAAAAAAAAAAAA5",
  r1: "0BBBBBBBBBBBBBBBBBBBB1",
  r2: "0BBBBBBBBBBBBBBBBBBBB2",
  r3: "0BBBBBBBBBBBBBBBBBBBB3",
  r4: "0BBBBBBBBBBBBBBBBBBBB4",
  r5: "0BBBBBBBBBBBBBBBBBBBB5",
  r6: "0BBBBBBBBBBBBBBBBBBBB6",
  r7: "0BBBBBBBBBBBBBBBBBBBB7",
  r8: "0BBBBBBBBBBBBBBBBBBBB8",
  r9: "0BBBBBBBBBBBBBBBBBBBB9",
};

describe("IDS 1.0 classification facet", () => {
  const baseStep = () => makeStep([
    `#10=IFCWALL('${G.w1}',$,'W-1',$,$,$,$,$,.STANDARD.);`,
    `#11=IFCWALL('${G.w2}',$,'W-2',$,$,$,$,$,.STANDARD.);`,
    `#12=IFCWALLTYPE('${G.wt1}',$,'WT-1',$,$,$,$,$,$,.STANDARD.);`,
    `#13=IFCRELDEFINESBYTYPE('${G.r1}',$,$,$,(#11),#12);`,
    "#20=IFCCLASSIFICATION($,'2015',$,'Uniclass 2015',$,$,$);",
    "#21=IFCCLASSIFICATION($,'2020',$,'OmniClass',$,$,$);",
    "#30=IFCCLASSIFICATIONREFERENCE($,'Ss_25','Wall and barrier systems',#20,$,$);",
    "#31=IFCCLASSIFICATIONREFERENCE($,'Ss_25_10_30','Framed wall systems',#30,$,$);",
    "#32=IFCCLASSIFICATIONREFERENCE($,'21-02 10','Interior Walls',#21,$,$);",
    // #10 has direct Uniclass reference (nested under Ss_25); #11 inherits Uniclass from its type #12
    `#40=IFCRELASSOCIATESCLASSIFICATION('${G.r2}',$,$,$,(#10),#31);`,
    `#41=IFCRELASSOCIATESCLASSIFICATION('${G.r3}',$,$,$,(#12),#31);`,
  ]);

  it("passes on direct occurrence, type-inherited, parent reference chain, and system-only checks", () => {
    const file = readIfcForIds(baseStep());
    if ("status" in file) throw new Error(file.reason);

    const exact = makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: "<classification><value><simpleValue>Ss_25_10_30</simpleValue></value><system><simpleValue>Uniclass 2015</simpleValue></system></classification>",
    });
    expect(checkIdsOnIfc(file, exact)).toMatchObject({
      status: "pass", checked: 2, passed: 2, failed: 0, findings: [],
      rule: { facet: "classification", entity: "IFCWALL", system: "Uniclass 2015", value: "Ss_25_10_30", cardinality: "required" },
    });

    // Parent classification reference in ReferencedSource chain also satisfies value
    const parentCode = makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: "<classification><system><simpleValue>Uniclass 2015</simpleValue></system><value><simpleValue>Ss_25</simpleValue></value></classification>",
    });
    expect(checkIdsOnIfc(file, parentCode)).toMatchObject({ status: "pass", checked: 2, passed: 2, failed: 0 });

    // System-only check (value omitted)
    const systemOnly = makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: "<classification><system><simpleValue>Uniclass 2015</simpleValue></system></classification>",
    });
    expect(checkIdsOnIfc(file, systemOnly)).toMatchObject({ status: "pass", checked: 2, passed: 2, failed: 0 });
  });

  it("reports missing-classification, different-classification-system, different-classification-value, and prohibited-classification", () => {
    const step = makeStep([
      `#10=IFCWALL('${G.w1}',$,'W-Unclassified',$,$,$,$,$,.STANDARD.);`,
      `#11=IFCWALL('${G.w2}',$,'W-WrongSystem',$,$,$,$,$,.STANDARD.);`,
      `#12=IFCWALL('${G.w3}',$,'W-WrongCode',$,$,$,$,$,.STANDARD.);`,
      "#20=IFCCLASSIFICATION($,'2015',$,'Uniclass 2015',$,$,$);",
      "#21=IFCCLASSIFICATION($,'2020',$,'OmniClass',$,$,$);",
      "#30=IFCCLASSIFICATIONREFERENCE($,'Ss_25_10_30','Framed wall',#20,$,$);",
      "#31=IFCCLASSIFICATIONREFERENCE($,'21-02 10','Interior wall',#21,$,$);",
      `#40=IFCRELASSOCIATESCLASSIFICATION('${G.r1}',$,$,$,(#11),#31);`,
      `#41=IFCRELASSOCIATESCLASSIFICATION('${G.r2}',$,$,$,(#12),#30);`,
    ]);
    const file = readIfcForIds(step);
    if ("status" in file) throw new Error(file.reason);

    const req = makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: "<classification><system><simpleValue>Uniclass 2015</simpleValue></system><value><simpleValue>Ss_25_10_99</simpleValue></value></classification>",
    });
    expect(checkIdsOnIfc(file, req)).toMatchObject({
      status: "fail", checked: 3, passed: 0, failed: 3,
      findings: [
        { globalId: G.w1, reason: "missing-classification" },
        { globalId: G.w2, reason: "different-classification-system" },
        { globalId: G.w3, reason: "different-classification-value" },
      ],
    });

    const prohibited = makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: '<classification cardinality="prohibited"><system><simpleValue>OmniClass</simpleValue></system></classification>',
    });
    expect(checkIdsOnIfc(file, prohibited)).toMatchObject({
      status: "fail", checked: 3, passed: 2, failed: 1,
      findings: [{ globalId: G.w2, reason: "prohibited-classification" }],
    });
  });

  it("supports Name fallback when Identification is null, direct IfcClassification association, and classification applicability", () => {
    const step = makeStep([
      `#10=IFCWALL('${G.w1}',$,'W-1',$,$,$,$,$,.STANDARD.);`,
      `#11=IFCWALL('${G.w2}',$,'W-2',$,$,$,$,$,.STANDARD.);`,
      "#20=IFCCLASSIFICATION($,$,$,'MasterFormat',$,$,$);",
      "#30=IFCCLASSIFICATIONREFERENCE($,$,'09 21 16',#20,$,$);",
      `#40=IFCRELASSOCIATESCLASSIFICATION('${G.r1}',$,$,$,(#10),#30);`,
      `#41=IFCRELASSOCIATESCLASSIFICATION('${G.r2}',$,$,$,(#11),#20);`,
    ]);
    const file = readIfcForIds(step);
    if ("status" in file) throw new Error(file.reason);

    // Direct IfcClassification passes system-only check
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: "<classification><system><simpleValue>MasterFormat</simpleValue></system></classification>",
    }))).toMatchObject({ status: "pass", checked: 2, passed: 2 });

    // Applicability filtered by classification value only checks #10
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `${entityApp("IFCWALL")}<classification><value><simpleValue>09 21 16</simpleValue></value></classification>`,
      requirements: "<attribute><name><simpleValue>Name</simpleValue></name><value><simpleValue>W-1</simpleValue></value></attribute>",
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
  });

  it("returns not-checked on cyclic classification reference chains", () => {
    const cyclic = makeStep([
      `#10=IFCWALL('${G.w1}',$,'W-1',$,$,$,$,$,.STANDARD.);`,
      "#30=IFCCLASSIFICATIONREFERENCE($,'A',$,#31,$,$);",
      "#31=IFCCLASSIFICATIONREFERENCE($,'B',$,#30,$,$);",
      `#40=IFCRELASSOCIATESCLASSIFICATION('${G.r1}',$,$,$,(#10),#30);`,
    ]);
    expect(checkIfcIds(cyclic, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: "<classification><system><simpleValue>Uniclass 2015</simpleValue></system></classification>",
    }))).toMatchObject({ status: "not-checked", code: "unsupported-ifc", reason: expect.stringContaining("cycle") });
  });
});

describe("IDS 1.0 material facet", () => {
  it("resolves all IFC4/IFC4X3 material representations plus type inheritance", () => {
    const step = makeStep([
      // 1. Direct IfcMaterial (Name + Category)
      `#10=IFCWALL('${G.w1}',$,'W-Direct',$,$,$,$,$,.STANDARD.);`,
      "#100=IFCMATERIAL('Concrete C30',$,'Concrete');",
      `#200=IFCRELASSOCIATESMATERIAL('${G.r1}',$,$,$,(#10),#100);`,

      // 2. IfcMaterialLayerSetUsage -> LayerSet -> Layer -> Material
      `#11=IFCWALL('${G.w2}',$,'W-Layer',$,$,$,$,$,.STANDARD.);`,
      "#101=IFCMATERIAL('Gypsum Board',$,'Drywall');",
      "#102=IFCMATERIALLAYER(#101,15.,$,'Finish Layer',$,'Finish',$);",
      "#103=IFCMATERIALLAYERSET((#102),'Partition Assembly',$);",
      "#104=IFCMATERIALLAYERSETUSAGE(#103,.AXIS2.,.POSITIVE.,0.,$);",
      `#201=IFCRELASSOCIATESMATERIAL('${G.r2}',$,$,$,(#11),#104);`,

      // 3. IfcMaterialProfileSetUsage -> ProfileSet -> Profile -> Material (on beam)
      `#12=IFCBEAM('${G.w3}',$,'B-Profile',$,$,$,$,$,.BEAM.);`,
      "#105=IFCMATERIAL('Steel S355',$,'Steel');",
      "#106=IFCMATERIALPROFILE('Main Flange',$,#105,$,$,'Structural');",
      "#107=IFCMATERIALPROFILESET('W12x26',$,(#106),$);",
      "#108=IFCMATERIALPROFILESETUSAGE(#107,$,$);",
      `#202=IFCRELASSOCIATESMATERIAL('${G.r3}',$,$,$,(#12),#108);`,

      // 4. IfcMaterialConstituentSet -> Constituent -> Material (on door)
      `#13=IFCDOOR('${G.d1}',$,'D-Constituent',$,$,$,$,$,2100.,900.,.DOOR.,.SINGLE_SWING_LEFT.,$);`,
      "#109=IFCMATERIAL('Oak Timber',$,'Wood');",
      "#110=IFCMATERIALCONSTITUENT('Leaf',$,#109,$,'Panel');",
      "#111=IFCMATERIALCONSTITUENTSET('Door Set',$,(#110));",
      `#203=IFCRELASSOCIATESMATERIAL('${G.r4}',$,$,$,(#13),#111);`,

      // 5. IfcMaterialList + Type-inherited via IfcRelDefinesByType (on second door)
      `#14=IFCDOOR('${G.d2}',$,'D-TypeInherited',$,$,$,$,$,2100.,900.,.DOOR.,.SINGLE_SWING_LEFT.,$);`,
      `#15=IFCDOORTYPE('${G.dt1}',$,'DT-1',$,$,$,$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);`,
      `#204=IFCRELDEFINESBYTYPE('${G.r5}',$,$,$,(#14),#15);`,
      "#112=IFCMATERIAL('Aluminum 6061',$,'Metal');",
      "#113=IFCMATERIALLIST((#112));",
      `#205=IFCRELASSOCIATESMATERIAL('${G.r6}',$,$,$,(#15),#113);`,
    ]);
    const file = readIfcForIds(step);
    if ("status" in file) throw new Error(file.reason);

    // Value-omitted existence check passes on both walls and both doors
    expect(checkIdsOnIfc(file, makeIds({ applicability: entityApp("IFCWALL"), requirements: "<material/>" }))).toMatchObject({ status: "pass", checked: 2, passed: 2 });
    expect(checkIdsOnIfc(file, makeIds({ applicability: entityApp("IFCDOOR"), requirements: "<material/>" }))).toMatchObject({ status: "pass", checked: 2, passed: 2 });

    // Match direct Category, LayerSetName, Profile Material, Constituent Material, Type-inherited List Material
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `${entityApp("IFCWALL")}<material><value><simpleValue>Concrete</simpleValue></value></material>`,
      requirements: "<material><value><simpleValue>Concrete C30</simpleValue></value></material>",
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `${entityApp("IFCWALL")}<material><value><simpleValue>Partition Assembly</simpleValue></value></material>`,
      requirements: "<material><value><simpleValue>Gypsum Board</simpleValue></value></material>",
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCBEAM"),
      requirements: "<material><value><simpleValue>Steel S355</simpleValue></value></material>",
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `${entityApp("IFCDOOR")}<material><value><simpleValue>Wood</simpleValue></value></material>`,
      requirements: "<material><value><simpleValue>Oak Timber</simpleValue></value></material>",
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `${entityApp("IFCDOOR")}<material><value><simpleValue>Aluminum 6061</simpleValue></value></material>`,
      requirements: "<material><value><simpleValue>Metal</simpleValue></value></material>",
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
  });

  it("reports missing-material, different-material, prohibited-material, and does not mask occurrence override", () => {
    const step = makeStep([
      `#10=IFCWALL('${G.w1}',$,'W-None',$,$,$,$,$,.STANDARD.);`,
      `#11=IFCWALL('${G.w2}',$,'W-Steel',$,$,$,$,$,.STANDARD.);`,
      `#12=IFCWALLTYPE('${G.wt1}',$,'WT-Concrete',$,$,$,$,$,$,.STANDARD.);`,
      `#20=IFCRELDEFINESBYTYPE('${G.r1}',$,$,$,(#11),#12);`,
      "#30=IFCMATERIAL('Concrete',$,$);",
      "#31=IFCMATERIAL('Steel',$,$);",
      `#40=IFCRELASSOCIATESMATERIAL('${G.r2}',$,$,$,(#12),#30);`,
      // Occurrence overrides type Concrete with Steel
      `#41=IFCRELASSOCIATESMATERIAL('${G.r3}',$,$,$,(#11),#31);`,
    ]);
    const file = readIfcForIds(step);
    if ("status" in file) throw new Error(file.reason);

    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: "<material><value><simpleValue>Concrete</simpleValue></value></material>",
    }))).toMatchObject({
      status: "fail", checked: 2, passed: 0, failed: 2,
      findings: [
        { globalId: G.w1, reason: "missing-material" },
        { globalId: G.w2, reason: "different-material" },
      ],
    });

    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: '<material cardinality="prohibited"><value><simpleValue>Steel</simpleValue></value></material>',
    }))).toMatchObject({
      status: "fail", checked: 2, passed: 1, failed: 1,
      findings: [{ globalId: G.w2, reason: "prohibited-material" }],
    });
  });
});

describe("IDS 1.0 partOf facet", () => {
  const hierarchyStep = () => makeStep([
    `#1=IFCPROJECT('${G.proj}',$,'Project',$,$,$,$,$,$);`,
    `#2=IFCSITE('${G.site}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
    `#3=IFCBUILDING('${G.bldg}',$,'Building A',$,$,$,$,$,.ELEMENT.,$,$,$);`,
    `#4=IFCBUILDINGSTOREY('${G.st1}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);`,
    `#5=IFCSPACE('${G.sp1}',$,'101',$,$,$,$,'Lobby',.ELEMENT.,.INTERNAL.,$);`,
    `#10=IFCWALL('${G.w1}',$,'W-1',$,$,$,$,$,.STANDARD.);`,
    `#11=IFCWALL('${G.w2}',$,'W-Uncontained',$,$,$,$,$,.STANDARD.);`,
    `#12=IFCOPENINGELEMENT('${G.op1}',$,'O-1',$,$,$,$,$,.OPENING.);`,
    `#13=IFCDOOR('${G.d1}',$,'D-1',$,$,$,$,$,2100.,900.,.DOOR.,.SINGLE_SWING_LEFT.,$);`,
    `#20=IFCSYSTEM('${G.sys1}',$,'HVAC-1',$,$);`,
    `#21=IFCDISTRIBUTIONSYSTEM('${G.sys2}',$,'Supply Air',$,$,$,.VENTILATION.);`,
    `#22=IFCDISTRIBUTIONPORT('${G.prt1}',$,'Inlet',$,$,$,$,.SINK.,.DUCT.,$);`,
    // Aggregation hierarchy: Project -> Site -> Building -> Storey -> Space
    `#30=IFCRELAGGREGATES('${G.r1}',$,$,$,#1,(#2));`,
    `#31=IFCRELAGGREGATES('${G.r2}',$,$,$,#2,(#3));`,
    `#32=IFCRELAGGREGATES('${G.r3}',$,$,$,#3,(#4));`,
    `#33=IFCRELAGGREGATES('${G.r4}',$,$,$,#4,(#5));`,
    // Containment: #10 in Storey #4; #11 uncontained
    `#34=IFCRELCONTAINEDINSPATIALSTRUCTURE('${G.r5}',$,$,$,(#10),#4);`,
    // Voids + Fills: #12 voids #10; #13 fills #12
    `#35=IFCRELVOIDSELEMENT('${G.r6}',$,$,$,#10,#12);`,
    `#36=IFCRELFILLSELEMENT('${G.r7}',$,$,$,#12,#13);`,
    // Group/System: #10 in #20 (IfcSystem), #20 in #21 (IfcDistributionSystem VENTILATION)
    `#37=IFCRELASSIGNSTOGROUP('${G.r8}',$,$,$,(#10),$,#20);`,
    `#38=IFCRELASSIGNSTOGROUP('${G.r9}',$,$,$,(#20),$,#21);`,
    // Nesting: #22 nested in #13
    `#39=IFCRELNESTS('1BBBBBBBBBBBBBBBBBBBB1',$,$,$,#13,(#22));`,
  ]);

  it("checks spatial containment, aggregation (direct & transitive), group, nesting, voids/fills, predefinedType, and omitted relation", () => {
    const file = readIfcForIds(hierarchyStep());
    if ("status" in file) throw new Error(file.reason);

    // IFCRELCONTAINEDINSPATIALSTRUCTURE: #10 passes, #11 fails
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: '<partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE"><entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity></partOf>',
    }))).toMatchObject({
      status: "fail", checked: 2, passed: 1, failed: 1,
      findings: [{ globalId: G.w2, reason: "not-part-of" }],
    });

    // IFCRELCONTAINEDINSPATIALSTRUCTURE is direct-only (does not jump via IFCRELAGGREGATES to IFCBUILDING)
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: '<partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE"><entity><name><simpleValue>IFCBUILDING</simpleValue></name></entity></partOf>',
    }))).toMatchObject({ status: "fail", checked: 2, passed: 0, failed: 2 });

    // IFCRELAGGREGATES: direct (Storey -> Building) and transitive (Storey -> Project)
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCBUILDINGSTOREY"),
      requirements: '<partOf relation="IFCRELAGGREGATES"><entity><name><simpleValue>IFCBUILDING</simpleValue></name></entity></partOf>',
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCBUILDINGSTOREY"),
      requirements: '<partOf relation="IFCRELAGGREGATES"><entity><name><simpleValue>IFCPROJECT</simpleValue></name></entity></partOf>',
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });

    // IFCRELASSIGNSTOGROUP: direct IfcSystem and transitive IfcDistributionSystem with predefinedType
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `${entityApp("IFCWALL")}<partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE"><entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity></partOf>`,
      requirements: '<partOf relation="IFCRELASSIGNSTOGROUP"><entity><name><simpleValue>IFCSYSTEM</simpleValue></name></entity></partOf>',
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `${entityApp("IFCWALL")}<partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE"><entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity></partOf>`,
      requirements: '<partOf relation="IFCRELASSIGNSTOGROUP"><entity><name><simpleValue>IFCDISTRIBUTIONSYSTEM</simpleValue></name><predefinedType><simpleValue>VENTILATION</simpleValue></predefinedType></entity></partOf>',
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `${entityApp("IFCWALL")}<partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE"><entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity></partOf>`,
      requirements: '<partOf relation="IFCRELASSIGNSTOGROUP"><entity><name><simpleValue>IFCDISTRIBUTIONSYSTEM</simpleValue></name><predefinedType><simpleValue>HEATING</simpleValue></predefinedType></entity></partOf>',
    }))).toMatchObject({ status: "fail", checked: 1, passed: 0, failed: 1, findings: [{ globalId: G.w1, reason: "not-part-of" }] });

    // IFCRELNESTS
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDISTRIBUTIONPORT"),
      requirements: '<partOf relation="IFCRELNESTS"><entity><name><simpleValue>IFCDOOR</simpleValue></name><predefinedType><simpleValue>DOOR</simpleValue></predefinedType></entity></partOf>',
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });

    // IFCRELVOIDSELEMENT and IFCRELFILLSELEMENT
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCOPENINGELEMENT"),
      requirements: '<partOf relation="IFCRELVOIDSELEMENT"><entity><name><simpleValue>IFCWALL</simpleValue></name><predefinedType><simpleValue>STANDARD</simpleValue></predefinedType></entity></partOf>',
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: '<partOf relation="IFCRELFILLSELEMENT"><entity><name><simpleValue>IFCOPENINGELEMENT</simpleValue></name></entity></partOf>',
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });

    // Omitted relation walks transitively across fills -> voids -> containment -> aggregation -> project!
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: "<partOf><entity><name><simpleValue>IFCBUILDING</simpleValue></name></entity></partOf>",
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });

    // Prohibited partOf
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: '<partOf cardinality="prohibited" relation="IFCRELFILLSELEMENT"><entity><name><simpleValue>IFCOPENINGELEMENT</simpleValue></name></entity></partOf>',
    }))).toMatchObject({ status: "fail", checked: 1, passed: 0, failed: 1, findings: [{ globalId: G.d1, reason: "prohibited-part-of" }] });
  });

  it("terminates safely on cyclic IFCRELAGGREGATES graphs without hanging", () => {
    const cyclic = makeStep([
      `#1=IFCBUILDING('${G.bldg}',$,'B1',$,$,$,$,$,.ELEMENT.,$,$,$);`,
      `#2=IFCBUILDINGSTOREY('${G.st1}',$,'S1',$,$,$,$,$,.ELEMENT.,0.);`,
      `#3=IFCRELAGGREGATES('${G.r1}',$,$,$,#1,(#2));`,
      `#4=IFCRELAGGREGATES('${G.r2}',$,$,$,#2,(#1));`,
    ]);
    expect(checkIfcIds(cyclic, makeIds({
      applicability: entityApp("IFCBUILDINGSTOREY"),
      requirements: '<partOf relation="IFCRELAGGREGATES"><entity><name><simpleValue>IFCPROJECT</simpleValue></name></entity></partOf>',
    }))).toMatchObject({ status: "fail", checked: 1, passed: 0, failed: 1, findings: [{ globalId: G.st1, reason: "not-part-of" }] });
  });
});

describe("Real MutinyBIM exportIfc round-trip with multi-facet IDS 1.0", () => {
  it("exports a MutinyBIM model to IFC4X3_ADD2 and validates entity + classification + material + partOf together", () => {
    let model: ModelState = { modelId: "ids-roundtrip", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const edit = (command: Command) => {
      const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
      if (!result.ok) throw new Error(result.error.message);
      model = result.model;
    };
    edit({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    edit({ type: "create_element_type", typeId: "wt-conc", name: "Concrete Wall", forKinds: ["wall"] });
    edit({
      type: "create_element", elementId: "w-classified", levelId: "L1", kind: "wall", typeId: "wt-conc",
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
      values: { "material.id": "Concrete" },
    });
    edit({
      type: "create_element", elementId: "w-unclassified", levelId: "L1", kind: "wall",
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 6000, y: 4000 } },
      values: { "material.id": "Concrete" },
    });
    edit({ type: "set_classification", elementIds: ["wt-conc"], system: "Uniclass 2015", code: "Ss_25_10_30" });
    edit({
      type: "create_hosted", elementId: "d-1", kind: "opening", openingType: "door", mark: "D-1",
      hostId: "w-classified", s: 2000, side: 1, size: { widthMm: 900, heightMm: 2100 },
    });

    const exported = exportIfc({
      model,
      project: { id: "ids-roundtrip", name: "IDS Round-Trip" },
      timeStamp: "2026-12-31T00:00:00Z",
    });
    const file = readIfcForIds(exported.bytes);
    if ("status" in file) throw new Error(file.reason);

    // Multi-facet requirement on IFCWALL: classification + material + partOf
    const multiWallIds = makeIds({
      name: "Every wall is classified, concrete, and contained in a storey",
      applicability: entityApp("IFCWALL"),
      requirements: [
        "<classification><system><simpleValue>Uniclass 2015</simpleValue></system><value><simpleValue>Ss_25_10_30</simpleValue></value></classification>",
        "<material><value><simpleValue>Concrete</simpleValue></value></material>",
        '<partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE"><entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity></partOf>',
      ].join(""),
    });
    const wallRes = checkIdsOnIfc(file, multiWallIds);
    expect(wallRes).toMatchObject({
      status: "fail",
      checked: 2,
      passed: 1,
      failed: 1,
      rule: { facet: "multiple", entity: "IFCWALL" },
      findings: [{ globalId: exported.report.globalIds["w-unclassified"], reason: "missing-classification" }],
    });

    // All walls pass material + partOf
    const matAndPartOf = makeIds({
      name: "Every wall is concrete and in a storey",
      applicability: entityApp("IFCWALL"),
      requirements: [
        "<material><value><simpleValue>Concrete</simpleValue></value></material>",
        '<partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE"><entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity></partOf>',
      ].join(""),
    });
    expect(checkIdsOnIfc(file, matAndPartOf)).toMatchObject({ status: "pass", checked: 2, passed: 2, failed: 0 });

    // Storey is aggregated in building; door is contained in storey
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCBUILDINGSTOREY"),
      requirements: '<partOf relation="IFCRELAGGREGATES"><entity><name><simpleValue>IFCBUILDING</simpleValue></name></entity></partOf>',
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: '<partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE"><entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity></partOf>',
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });
  });
});

describe("OutsideProfile fail-closed rejections", () => {
  const step = makeStep([`#10=IFCWALL('${G.w1}',$,'W-1',$,$,$,$,$,.STANDARD.);`]);

  it("refuses unsupported facets, relations, restrictions, cardinalities, URIs, and non-rooted entities", () => {
    const unsupportedCases = [
      // Non-rooted or unknown entity in applicability
      makeIds({ applicability: entityApp("IFCMATERIAL"), requirements: "<material/>" }),
      makeIds({ applicability: entityApp("IFCCARTESIANPOINT"), requirements: "<material/>" }),
      makeIds({ applicability: entityApp("IfcWall"), requirements: "<material/>" }),
      // Unsupported facet in requirements
      makeIds({ applicability: entityApp("IFCWALL"), requirements: "<unknownFacet/>" }),
      // Classification missing required <system> in requirements
      makeIds({ applicability: entityApp("IFCWALL"), requirements: "<classification><value><simpleValue>Ss_25</simpleValue></value></classification>" }),
      // Classification / material with uri attribute
      makeIds({ applicability: entityApp("IFCWALL"), requirements: '<classification uri="https://example.invalid/c"><system><simpleValue>Uniclass 2015</simpleValue></system></classification>' }),
      makeIds({ applicability: entityApp("IFCWALL"), requirements: '<material uri="https://example.invalid/m"/>' }),
      // Optional cardinality on classification / material / partOf
      makeIds({ applicability: entityApp("IFCWALL"), requirements: '<classification cardinality="optional"><system><simpleValue>Uniclass 2015</simpleValue></system></classification>' }),
      makeIds({ applicability: entityApp("IFCWALL"), requirements: '<material cardinality="optional"/>' }),
      makeIds({ applicability: entityApp("IFCWALL"), requirements: '<partOf cardinality="optional"><entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity></partOf>' }),
      // Unsupported partOf relation
      makeIds({ applicability: entityApp("IFCWALL"), requirements: '<partOf relation="IFCRELCONNECTSELEMENTS"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></partOf>' }),
      // XSD restriction inside classification/material value
      makeIds({
        applicability: entityApp("IFCWALL"),
        requirements: '<material><value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:string"><xs:pattern value="Concrete.*"/></xs:restriction></value></material>',
      }),
      // Empty requirements
      makeIds({ applicability: entityApp("IFCWALL"), requirements: "" }),
      // IFC4-only specification (does not include IFC4X3_ADD2)
      makeIds({ ifcVersion: "IFC4", applicability: entityApp("IFCWALL"), requirements: "<material/>" }),
    ];
    for (const badIds of unsupportedCases) {
      expect(checkIfcIds(step, badIds)).toMatchObject({ status: "not-checked", code: "unsupported-ids" });
    }
  });
});
