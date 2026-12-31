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
  readonly minOccurs?: string;
  readonly maxOccurs?: string;
  readonly omitOccurs?: boolean;
  readonly applicability: string;
  readonly requirements?: string;
}): string {
  const name = opts.name ?? "Test IDS specification";
  const version = opts.ifcVersion ?? "IFC4X3_ADD2";
  const occursAttrs = opts.omitOccurs
    ? ""
    : `${opts.minOccurs !== undefined ? ` minOccurs="${opts.minOccurs}"` : ' minOccurs="1"'}${opts.maxOccurs !== undefined ? ` maxOccurs="${opts.maxOccurs}"` : ' maxOccurs="unbounded"'}`;
  const reqXml = opts.requirements === undefined ? "" : `      <requirements>${opts.requirements}</requirements>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ids xmlns="http://standards.buildingsmart.org/IDS">',
    `  <info><title>${name}</title></info>`,
    "  <specifications>",
    `    <specification name="${name}" ifcVersion="${version}">`,
    `      <applicability${occursAttrs}>`,
    `        ${opts.applicability}`,
    "      </applicability>",
    ...(reqXml ? [reqXml] : []),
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

  it("refuses unsupported facets, relations, unsupported XSD facets, cardinalities, URIs, and non-rooted entities", () => {
    const unsupportedCases = [
      // Non-rooted or unknown entity in applicability
      makeIds({ applicability: entityApp("IFCMATERIAL"), requirements: "<material/>" }),
      makeIds({ applicability: entityApp("IFCCARTESIANPOINT"), requirements: "<material/>" }),
      makeIds({ applicability: entityApp("IfcWall"), requirements: "<material/>" }),
      // Non-rooted entity inside enumeration
      makeIds({
        applicability: '<entity><name><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:string"><xs:enumeration value="IFCMATERIAL"/></xs:restriction></name></entity>',
        requirements: "<material/>",
      }),
      // Unsupported facet in requirements
      makeIds({ applicability: entityApp("IFCWALL"), requirements: "<unknownFacet/>" }),
      // Classification missing required <system> in requirements
      makeIds({ applicability: entityApp("IFCWALL"), requirements: "<classification><value><simpleValue>Ss_25</simpleValue></value></classification>" }),
      // Classification / material with uri attribute
      makeIds({ applicability: entityApp("IFCWALL"), requirements: '<classification uri="https://example.invalid/c"><system><simpleValue>Uniclass 2015</simpleValue></system></classification>' }),
      makeIds({ applicability: entityApp("IFCWALL"), requirements: '<material uri="https://example.invalid/m"/>' }),
      // Invalid cardinality value
      makeIds({ applicability: entityApp("IFCWALL"), requirements: '<classification cardinality="maybe"><system><simpleValue>Uniclass 2015</simpleValue></system></classification>' }),
      // Unsupported partOf relation
      makeIds({ applicability: entityApp("IFCWALL"), requirements: '<partOf relation="IFCRELCONNECTSELEMENTS"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></partOf>' }),
      // Unsupported XSD facets: fractionDigits, totalDigits, whiteSpace, empty restriction, unsupported base
      makeIds({
        applicability: entityApp("IFCWALL"),
        requirements: '<material><value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:decimal"><xs:fractionDigits value="2"/></xs:restriction></value></material>',
      }),
      makeIds({
        applicability: entityApp("IFCWALL"),
        requirements: '<material><value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:decimal"><xs:totalDigits value="4"/></xs:restriction></value></material>',
      }),
      makeIds({
        applicability: entityApp("IFCWALL"),
        requirements: '<material><value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:string"><xs:whiteSpace value="collapse"/></xs:restriction></value></material>',
      }),
      makeIds({
        applicability: entityApp("IFCWALL"),
        requirements: '<material><value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:string"/></value></material>',
      }),
      makeIds({
        applicability: entityApp("IFCWALL"),
        requirements: '<material><value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:date"><xs:enumeration value="2026-01-01"/></xs:restriction></value></material>',
      }),
      // Empty requirements when maxOccurs != 0
      makeIds({ applicability: entityApp("IFCWALL"), requirements: "" }),
      // IFC4-only specification (does not include IFC4X3_ADD2)
      makeIds({ ifcVersion: "IFC4", applicability: entityApp("IFCWALL"), requirements: "<material/>" }),
      // Invalid minOccurs / maxOccurs
      makeIds({ minOccurs: "-1", maxOccurs: "unbounded", applicability: entityApp("IFCWALL"), requirements: "<material/>" }),
      makeIds({ minOccurs: "5", maxOccurs: "2", applicability: entityApp("IFCWALL"), requirements: "<material/>" }),
      makeIds({ minOccurs: "unbounded", maxOccurs: "unbounded", applicability: entityApp("IFCWALL"), requirements: "<material/>" }),
    ];
    for (const badIds of unsupportedCases) {
      expect(checkIfcIds(step, badIds)).toMatchObject({ status: "not-checked", code: "unsupported-ids" });
    }
  });

  it("names the unsupported XSD facet clearly in the not-checked reason", () => {
    const res = checkIfcIds(step, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: '<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:decimal"><xs:fractionDigits value="2"/></xs:restriction></value></attribute>',
    }));
    expect(res).toMatchObject({ status: "not-checked", code: "unsupported-ids", reason: expect.stringContaining("fractionDigits") });
  });
});

describe("IDS 1.0 XSD <xs:restriction> value matching", () => {
  const XS = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
  const XSD = 'xmlns:xsd="http://www.w3.org/2001/XMLSchema"';

  it("supports enumeration across string (case-sensitive), integer, decimal/double/float, and boolean, with xs:/xsd:/default XSD namespaces", () => {
    const step = makeStep([
      `#10=IFCWALL('${G.w1}',$,'W-A',$,$,$,$,$,.STANDARD.);`,
      `#11=IFCWALL('${G.w2}',$,'W-b',$,$,$,$,$,.STANDARD.);`,
      `#12=IFCWALL('${G.w3}',$,'W-C',$,$,$,$,$,.STANDARD.);`,
      "#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('60'),$);",
      "#21=IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCTEXT('0.30000000000000004'),$);",
      "#22=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCLABEL('1'),$);",
      "#23=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('90'),$);",
      "#24=IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCTEXT('0.45'),$);",
      "#25=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCLABEL('false'),$);",
      `#30=IFCPROPERTYSET('${G.r1}',$,'Pset_WallCommon',$,(#20,#21,#22));`,
      `#31=IFCPROPERTYSET('${G.r2}',$,'Pset_WallCommon',$,(#23,#24,#25));`,
      `#40=IFCRELDEFINESBYPROPERTIES('${G.r3}',$,$,$,(#10),#30);`,
      `#41=IFCRELDEFINESBYPROPERTIES('${G.r4}',$,$,$,(#11,#12),#31);`,
    ]);
    const file = readIfcForIds(step);
    if ("status" in file) throw new Error(file.reason);

    // String enumeration (case-sensitive: W-b fails W-B) using xs: prefix
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:enumeration value="W-A"/><xs:enumeration value="W-B"/><xs:enumeration value="W-C"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({
      status: "fail", checked: 3, passed: 2, failed: 1,
      findings: [{ globalId: G.w2, reason: "different-name" }],
    });

    // Integer enumeration using xsd: prefix
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: `<property dataType="IFCLABEL"><propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet><baseName><simpleValue>FireRating</simpleValue></baseName><value><xsd:restriction ${XSD} base="xsd:integer"><xsd:enumeration value="60"/><xsd:enumeration value="90"/></xsd:restriction></value></property>`,
    }))).toMatchObject({ status: "pass", checked: 3, passed: 3, failed: 0 });

    // Double enumeration with default XSD namespace and 1e-6 float tolerance (0.30000000000000004 == 0.3)
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: '<property dataType="IFCTEXT"><propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet><baseName><simpleValue>ThermalTransmittance</simpleValue></baseName><value><restriction xmlns="http://www.w3.org/2001/XMLSchema" base="double"><enumeration value="0.3"/><enumeration value="0.45"/></restriction></value></property>',
    }))).toMatchObject({ status: "pass", checked: 3, passed: 3, failed: 0 });

    // Boolean enumeration ("1" matches "true", "false" does not)
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: `<property dataType="IFCLABEL"><propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet><baseName><simpleValue>IsExternal</simpleValue></baseName><value><xs:restriction ${XS} base="xs:boolean"><xs:enumeration value="true"/></xs:restriction></value></property>`,
    }))).toMatchObject({
      status: "fail", checked: 3, passed: 1, failed: 2,
      findings: [{ globalId: G.w2, reason: "different-value" }, { globalId: G.w3, reason: "different-value" }],
    });

    // Enumeration in applicability (only checks W-A and W-C, skips W-b)
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `${entityApp("IFCWALL")}<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:enumeration value="W-A"/><xs:enumeration value="W-C"/></xs:restriction></value></attribute>`,
      requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:pattern value="W-[AC]"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({ status: "pass", checked: 2, passed: 2, failed: 0 });
  });

  it("enforces implicitly anchored full-string xs:pattern and fails closed on unsafe or unsupported XSD patterns", () => {
    const step = makeStep([
      `#10=IFCDOOR('${G.d1}',$,'D-101',$,$,$,$,$,2100.,900.,.DOOR.,.SINGLE_SWING_LEFT.,$);`,
      `#11=IFCDOOR('${G.d2}',$,'PREFIX-D-101-SUFFIX',$,$,$,$,$,2100.,900.,.DOOR.,.SINGLE_SWING_LEFT.,$);`,
    ]);
    const file = readIfcForIds(step);
    if ("status" in file) throw new Error(file.reason);

    // Partial substring MUST NOT pass — pattern is implicitly anchored ^(?:D-[0-9]+)$
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:pattern value="D-[0-9]+"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({
      status: "fail", checked: 2, passed: 1, failed: 1,
      findings: [{ globalId: G.d2, reason: "different-name" }],
    });

    // Multiple <xs:pattern> entries inside one restriction are OR'd per W3C XSD
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:pattern value="D-[0-9]+"/><xs:pattern value="PREFIX-D-[0-9]+-SUFFIX"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({ status: "pass", checked: 2, passed: 2, failed: 0 });

    // XSD escaped hyphen `\-` outside character class works cleanly
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `${entityApp("IFCDOOR")}<attribute><name><simpleValue>Name</simpleValue></name><value><simpleValue>D-101</simpleValue></value></attribute>`,
      requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:pattern value="D\\-[0-9]{3}"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });

    // Safe bounded repetition like Uniclass Ss(_[0-9]{2}){1,4} works cleanly
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `${entityApp("IFCDOOR")}<attribute><name><simpleValue>Name</simpleValue></name><value><simpleValue>D-101</simpleValue></value></attribute>`,
      requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:pattern value="D(-[0-9]{3}){1,2}"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({ status: "pass", checked: 1, passed: 1 });

    // Unsafe ReDoS patterns & unsupported XSD regex features MUST fail closed to not-checked
    const badPatterns = [
      "(a+)+",
      "(a*)*",
      "(a+)*",
      "(a?)+",
      "([a-z]+)+",
      "(a|a)+",
      "(a|aa)+",
      ".*.*",
      "a{0,9999}",
      "[a-z-[aeiou]]",
      "\\i\\c*",
      "\\p{IsBasicLatin}+",
      "(?=D)D-[0-9]+",
      "(D)\\1",
      "[unclosed",
      "D-[0-9]+?",
    ];
    for (const pat of badPatterns) {
      const res = checkIdsOnIfc(file, makeIds({
        applicability: entityApp("IFCDOOR"),
        requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:pattern value="${pat}"/></xs:restriction></value></attribute>`,
      }));
      expect(res).toMatchObject({ status: "not-checked", code: "unsupported-ids" });
    }
  });

  it("enforces numeric bounds (minInclusive, maxInclusive, minExclusive, maxExclusive), combined ranges, and fails non-numeric actual values", () => {
    const step = makeStep([
      `#10=IFCWALL('${G.w1}',$,'10',$,$,$,$,$,.STANDARD.);`,
      `#11=IFCWALL('${G.w2}',$,'15.5',$,$,$,$,$,.STANDARD.);`,
      `#12=IFCWALL('${G.w3}',$,'20',$,$,$,$,$,.STANDARD.);`,
      `#13=IFCWALL('${G.d1}',$,'not-a-number',$,$,$,$,$,.STANDARD.);`,
    ]);
    const file = readIfcForIds(step);
    if ("status" in file) throw new Error(file.reason);

    // Inclusive range [10, 20]: 10, 15.5, 20 pass; non-numeric fails
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:double"><xs:minInclusive value="10"/><xs:maxInclusive value="20"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({
      status: "fail", checked: 4, passed: 3, failed: 1,
      findings: [{ globalId: G.d1, reason: "different-name" }],
    });

    // Strict exclusive range (10, 20): boundary equality 10 and 20 FAIL, only 15.5 passes
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:double"><xs:minExclusive value="10"/><xs:maxExclusive value="20"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({
      status: "fail", checked: 4, passed: 1, failed: 3,
      findings: [
        { globalId: G.w1, reason: "different-name" },
        { globalId: G.w3, reason: "different-name" },
        { globalId: G.d1, reason: "different-name" },
      ],
    });

    // Exact integer bounds on xs:integer: 10 and 20 pass [10, 20], 15.5 and 'not-a-number' fail
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:integer"><xs:minInclusive value="10"/><xs:maxInclusive value="20"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({
      status: "fail", checked: 4, passed: 2, failed: 2,
      findings: [{ globalId: G.w2, reason: "different-name" }, { globalId: G.d1, reason: "different-name" }],
    });

    // Invalid numeric bounds in IDS XML (NaN, Infinity, non-numeric, float on integer, bound on string) fail closed
    for (const badRestriction of [
      `<xs:restriction ${XS} base="xs:double"><xs:minInclusive value="NaN"/></xs:restriction>`,
      `<xs:restriction ${XS} base="xs:double"><xs:maxInclusive value="INF"/></xs:restriction>`,
      `<xs:restriction ${XS} base="xs:double"><xs:minExclusive value="abc"/></xs:restriction>`,
      `<xs:restriction ${XS} base="xs:integer"><xs:minInclusive value="1.5"/></xs:restriction>`,
      `<xs:restriction ${XS} base="xs:string"><xs:minInclusive value="10"/></xs:restriction>`,
    ]) {
      expect(checkIdsOnIfc(file, makeIds({
        applicability: entityApp("IFCWALL"),
        requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value>${badRestriction}</value></attribute>`,
      }))).toMatchObject({ status: "not-checked", code: "unsupported-ids" });
    }
  });

  it("enforces string length, minLength, maxLength and combined facets (AND across facet kinds, OR across enumeration)", () => {
    const step = makeStep([
      `#10=IFCWALL('${G.w1}',$,'W-01',$,$,$,$,$,.STANDARD.);`,
      `#11=IFCWALL('${G.w2}',$,'W-1',$,$,$,$,$,.STANDARD.);`,
      `#12=IFCWALL('${G.w3}',$,'W-00001',$,$,$,$,$,.STANDARD.);`,
    ]);
    const file = readIfcForIds(step);
    if ("status" in file) throw new Error(file.reason);

    // Exact length = 4 -> only W-01 passes
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:length value="4"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({
      status: "fail", checked: 3, passed: 1, failed: 2,
      findings: [{ globalId: G.w2, reason: "different-name" }, { globalId: G.w3, reason: "different-name" }],
    });

    // Combined minLength=4 + maxLength=7 + pattern="W-[0-9]+" -> W-01 and W-00001 pass, W-1 fails minLength
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCWALL"),
      requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:minLength value="4"/><xs:maxLength value="7"/><xs:pattern value="W-[0-9]+"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({
      status: "fail", checked: 3, passed: 2, failed: 1,
      findings: [{ globalId: G.w2, reason: "different-name" }],
    });

    // Invalid length facets fail closed
    for (const bad of [
      `<xs:restriction ${XS} base="xs:string"><xs:minLength value="-1"/></xs:restriction>`,
      `<xs:restriction ${XS} base="xs:integer"><xs:length value="4"/></xs:restriction>`,
    ]) {
      expect(checkIdsOnIfc(file, makeIds({
        applicability: entityApp("IFCWALL"),
        requirements: `<attribute><name><simpleValue>Name</simpleValue></name><value>${bad}</value></attribute>`,
      }))).toMatchObject({ status: "not-checked", code: "unsupported-ids" });
    }
  });

  it("applies <xs:restriction> uniformly across entity, attribute, property, classification, material, partOf and all requirement cardinalities", () => {
    const step = makeStep([
      `#1=IFCBUILDING('${G.bldg}',$,'Building A',$,$,$,$,$,.ELEMENT.,$,$,$);`,
      `#2=IFCBUILDINGSTOREY('${G.st1}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);`,
      `#3=IFCRELAGGREGATES('${G.r1}',$,$,$,#1,(#2));`,
      `#10=IFCWALL('${G.w1}',$,'W-1',$,$,$,$,$,.STANDARD.);`,
      `#11=IFCDOOR('${G.d1}',$,'D-1',$,$,$,$,$,2100.,900.,.DOOR.,.SINGLE_SWING_LEFT.,$);`,
      `#12=IFCDOOR('${G.d2}',$,$,$,$,$,$,$,2100.,900.,.GATE.,.SINGLE_SWING_LEFT.,$);`,
      `#15=IFCRELCONTAINEDINSPATIALSTRUCTURE('${G.r2}',$,$,$,(#10,#11),#2);`,
      "#20=IFCPROPERTYSINGLEVALUE('FireCode',$,IFCLABEL('F60'),$);",
      `#21=IFCPROPERTYSET('${G.r3}',$,'Pset_DoorCustom',$,(#20));`,
      `#22=IFCRELDEFINESBYPROPERTIES('${G.r4}',$,$,$,(#11),#21);`,
      "#30=IFCCLASSIFICATION($,'2015',$,'Uniclass 2015',$,$,$);",
      "#31=IFCCLASSIFICATIONREFERENCE($,'Ss_25_30_20','Door systems',#30,$,$);",
      `#32=IFCRELASSOCIATESCLASSIFICATION('${G.r5}',$,$,$,(#11),#31);`,
      "#40=IFCMATERIAL('Oak Wood',$,'Timber');",
      `#41=IFCRELASSOCIATESMATERIAL('${G.r6}',$,$,$,(#11),#40);`,
    ]);
    const file = readIfcForIds(step);
    if ("status" in file) throw new Error(file.reason);

    // 1. Entity name enumeration + predefinedType pattern
    expect(checkIdsOnIfc(file, makeIds({
      applicability: `<entity><name><xs:restriction ${XS} base="xs:string"><xs:enumeration value="IFCWALL"/><xs:enumeration value="IFCDOOR"/></xs:restriction></name><predefinedType><xs:restriction ${XS} base="xs:string"><xs:pattern value="(STANDARD|DOOR)"/></xs:restriction></predefinedType></entity>`,
      requirements: `<attribute><name><xs:restriction ${XS} base="xs:string"><xs:enumeration value="Name"/></xs:restriction></name><value><xs:restriction ${XS} base="xs:string"><xs:pattern value="[WD]-[0-9]+"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({ status: "pass", checked: 2, passed: 2, failed: 0 });

    // 2. Property propertySet pattern + baseName pattern + value pattern + optional cardinality (d2 has no Pset_Door*, passes!)
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: `<property dataType="IFCLABEL" cardinality="optional"><propertySet><xs:restriction ${XS} base="xs:string"><xs:pattern value="Pset_Door.*"/></xs:restriction></propertySet><baseName><xs:restriction ${XS} base="xs:string"><xs:pattern value="Fire.*"/></xs:restriction></baseName><value><xs:restriction ${XS} base="xs:string"><xs:pattern value="F[0-9]+"/></xs:restriction></value></property>`,
    }))).toMatchObject({ status: "pass", checked: 2, passed: 2, failed: 0 });

    // 3. Prohibited attribute and prohibited property
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: `<attribute cardinality="prohibited"><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:pattern value="D-[0-9]+"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({
      status: "fail", checked: 2, passed: 1, failed: 1,
      findings: [{ globalId: G.d1, reason: "prohibited-name" }],
    });
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: `<property dataType="IFCLABEL" cardinality="prohibited"><propertySet><simpleValue>Pset_DoorCustom</simpleValue></propertySet><baseName><simpleValue>FireCode</simpleValue></baseName><value><xs:restriction ${XS} base="xs:string"><xs:enumeration value="F60"/></xs:restriction></value></property>`,
    }))).toMatchObject({
      status: "fail", checked: 2, passed: 1, failed: 1,
      findings: [{ globalId: G.d1, reason: "prohibited-property" }],
    });

    // 4. Optional attribute: d2 has null Name -> passes; d1 has Name='D-1' matching pattern -> passes
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: `<attribute cardinality="optional"><name><simpleValue>Name</simpleValue></name><value><xs:restriction ${XS} base="xs:string"><xs:pattern value="D-[0-9]+"/></xs:restriction></value></attribute>`,
    }))).toMatchObject({ status: "pass", checked: 2, passed: 2, failed: 0 });

    // 5. Classification system & value pattern, material pattern, partOf entity pattern (all with optional cardinality on d2)
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: [
        `<classification cardinality="optional"><system><xs:restriction ${XS} base="xs:string"><xs:pattern value="Uniclass.*"/></xs:restriction></system><value><xs:restriction ${XS} base="xs:string"><xs:pattern value="Ss(_[0-9]{2}){3}"/></xs:restriction></value></classification>`,
        `<material cardinality="optional"><value><xs:restriction ${XS} base="xs:string"><xs:pattern value=".*Wood"/></xs:restriction></value></material>`,
        `<partOf cardinality="optional" relation="IFCRELCONTAINEDINSPATIALSTRUCTURE"><entity><name><xs:restriction ${XS} base="xs:string"><xs:pattern value="IFCBUILDING.*"/></xs:restriction></name></entity></partOf>`,
      ].join(""),
    }))).toMatchObject({ status: "pass", checked: 2, passed: 2, failed: 0 });

    // Attribute name restriction matching unsupported attribute (Description) fails closed
    expect(checkIdsOnIfc(file, makeIds({
      applicability: entityApp("IFCDOOR"),
      requirements: `<attribute><name><xs:restriction ${XS} base="xs:string"><xs:enumeration value="Name"/><xs:enumeration value="Description"/></xs:restriction></name><value><simpleValue>D-1</simpleValue></value></attribute>`,
    }))).toMatchObject({ status: "not-checked", code: "unsupported-ids" });
  });
});

describe("IDS 1.0 specification minOccurs / maxOccurs cardinality", () => {
  const step = makeStep([
    `#10=IFCWALL('${G.w1}',$,'W-1',$,$,$,$,$,.STANDARD.);`,
    `#11=IFCWALL('${G.w2}',$,'W-2',$,$,$,$,$,.STANDARD.);`,
    `#12=IFCWALL('${G.w3}',$,'W-3',$,$,$,$,$,.STANDARD.);`,
  ]);
  const file = readIfcForIds(step);
  if ("status" in file) throw new Error(file.reason);
  const wallNameReq = '<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:string"><xs:pattern value="W-[0-9]+"/></xs:restriction></value></attribute>';

  it("passes optional minOccurs=0 when 0 entities match applicability, and fails required minOccurs=1", () => {
    expect(checkIdsOnIfc(file, makeIds({
      minOccurs: "0", maxOccurs: "unbounded",
      applicability: entityApp("IFCDOOR"),
      requirements: wallNameReq,
    }))).toMatchObject({ status: "pass", checked: 0, passed: 0, failed: 0 });

    expect(checkIdsOnIfc(file, makeIds({
      minOccurs: "1", maxOccurs: "unbounded",
      applicability: entityApp("IFCDOOR"),
      requirements: wallNameReq,
    }))).toMatchObject({ status: "fail", checked: 0, passed: 0, failed: 0, reason: "no-required-objects" });
  });

  it("enforces prohibited applicability minOccurs=0 maxOccurs=0 (with empty or omitted requirements)", () => {
    // 0 doors -> pass
    expect(checkIdsOnIfc(file, makeIds({
      minOccurs: "0", maxOccurs: "0",
      applicability: entityApp("IFCDOOR"),
    }))).toMatchObject({ status: "pass", checked: 0, passed: 0, failed: 0, rule: { facet: "none", minOccurs: 0, maxOccurs: 0 } });

    // 3 walls -> fail with prohibited-objects and 3 prohibited-object findings
    expect(checkIdsOnIfc(file, makeIds({
      minOccurs: "0", maxOccurs: "0",
      applicability: entityApp("IFCWALL"),
      requirements: "",
    }))).toMatchObject({
      status: "fail", checked: 3, passed: 0, failed: 3, reason: "prohibited-objects",
      findings: [
        { globalId: G.w1, reason: "prohibited-object" },
        { globalId: G.w2, reason: "prohibited-object" },
        { globalId: G.w3, reason: "prohibited-object" },
      ],
    });
  });

  it("enforces numeric minOccurs / maxOccurs ranges (too-few, in-range, too-many)", () => {
    // 3 walls in [2, 5] -> pass
    expect(checkIdsOnIfc(file, makeIds({
      minOccurs: "2", maxOccurs: "5",
      applicability: entityApp("IFCWALL"),
      requirements: wallNameReq,
    }))).toMatchObject({ status: "pass", checked: 3, passed: 3, failed: 0 });

    // 3 walls with minOccurs=4 -> fail too-few-objects
    expect(checkIdsOnIfc(file, makeIds({
      minOccurs: "4", maxOccurs: "10",
      applicability: entityApp("IFCWALL"),
      requirements: wallNameReq,
    }))).toMatchObject({ status: "fail", checked: 3, passed: 3, failed: 0, reason: "too-few-objects" });

    // 3 walls with maxOccurs=2 -> fail too-many-objects
    expect(checkIdsOnIfc(file, makeIds({
      minOccurs: "1", maxOccurs: "2",
      applicability: entityApp("IFCWALL"),
      requirements: wallNameReq,
    }))).toMatchObject({ status: "fail", checked: 3, passed: 3, failed: 0, reason: "too-many-objects" });
  });
});
