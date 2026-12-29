/**
 * @jest-environment node
 *
 * #2273 second step: check findings as BCF 3.0 topics through the `bcf`
 * export target. One topic per finding, its GUID made from the finding id, the
 * native elements selected by the GlobalIds the IFC export gives them, a
 * linked-model element by its own GlobalId, and a camera aimed at the clash.
 * The XML follows the order of the published BCF 3.0 schemas (markup.xsd,
 * visinfo.xsd, extensions.xsd), checked here element by element, and the
 * import preview reads the file back.
 */
import { asElementId } from "@permitzip/bim-kernel";
import { bcfClashTopicsSheetSpec } from "@permitzip/bim-pack-architecture";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { bcfFindingTopicGuidIn, bcfImportPlan, projectNamespace, readBcfFile, type BcfFindingInput } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { BCF_EXPORT_TARGET, exportIfc, readStoredZip, writeBcf } from "../src";
import { PROJECT_ID, syntheticModel } from "./c5i-model";

const TIME = "2026-12-28T09:00:00Z";
const project = { id: PROJECT_ID, name: "Synthetic kitchen", number: "0001" };

interface XmlNode { readonly name: string; readonly attrs: Record<string, string>; readonly children: XmlNode[]; text: string }
function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  const re = /<\?[^>]*\?>|<(\/?)([A-Za-z_][\w.-]*)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const top = stack[stack.length - 1]!;
    if (m[5] !== undefined) { top.text += m[5]; continue; }
    if (!m[2]) continue;
    if (m[1]) { expect(top.name).toBe(m[2]); stack.pop(); continue; }
    const attrs: Record<string, string> = {};
    for (const a of (m[3] ?? "").matchAll(/([\w:.-]+)="([^"]*)"/g)) attrs[a[1]!] = a[2]!;
    const node: XmlNode = { name: m[2], attrs, children: [], text: "" };
    top.children.push(node);
    if (!m[4]) stack.push(node);
  }
  expect(stack).toHaveLength(1);
  return root.children[0]!;
}
const child = (n: XmlNode, name: string) => n.children.find((c) => c.name === name);
const decode = (s: string) => s.trim().replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
function inSchemaOrder(n: XmlNode, sequence: readonly string[], required: readonly string[]): void {
  const names = n.children.map((c) => c.name);
  for (const name of names) expect(sequence).toContain(name);
  const positions = names.map((name) => sequence.indexOf(name));
  expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  for (const r of required) expect(names).toContain(r);
}
const TOPIC_SEQUENCE = ["ReferenceLinks", "Title", "Priority", "Index", "Labels", "CreationDate", "CreationAuthor", "ModifiedDate", "ModifiedAuthor", "DueDate", "AssignedTo", "Stage", "Description", "BimSnippet", "DocumentReferences", "RelatedTopics", "Comments", "Viewpoints"];
const EXTENSIONS_SEQUENCE = ["TopicTypes", "TopicStatuses", "Priorities", "TopicLabels", "Users", "SnippetTypes", "Stages"];
const ORTHOGONAL_SEQUENCE = ["CameraViewPoint", "CameraDirection", "CameraUpVector", "ViewToWorldScale", "AspectRatio"];

const LINKED_GUID = "2O2Fr$t4X7Zf8NOew3FLOH";
/** A hard clash with a point, and a clearance finding with no point, a linked duct and an element the model lost. */
const FINDINGS: readonly BcfFindingInput[] = [
  { id: "clash-hard:fryer-1|wall-1", rule: "clash-hard", severity: "error", message: "Fryer K-2 runs into the partition wall", elementIds: ["fryer-1", "wall-1"], level: "Level 1", point: { x: 300, y: 0, z: 450 }, fixHint: "Move the fryer 300 mm east." },
  { id: "clearance-front:panel-p1", rule: "clearance-front", severity: "warning", message: "Panel P1 working space is blocked", elementIds: ["panel-p1", "gone-1"], linked: [{ modelId: "mep-link", globalId: LINKED_GUID, name: "Duct D-7", ifcClass: "IfcDuctSegment" }] },
];

describe("#2273 check findings as BCF 3.0 topics", () => {
  it("writes one topic per finding: GUID from the finding id, GlobalIds of the IFC export, the linked GlobalId, a camera on the clash", () => {
    const model = syntheticModel();
    const result = writeBcf({ model, project, timeStamp: TIME, findings: FINDINGS });
    const files = readStoredZip(result.bytes);
    const text = (name: string) => new TextDecoder().decode(files.get(name));
    expect(result.topics).toEqual([]);
    expect(result.findingTopics.map((t) => t.findingId)).toEqual(FINDINGS.map((f) => f.id));
    const ns = projectNamespace(PROJECT_ID);
    const ifc = exportIfc({ model, project, timeStamp: TIME });

    const [hard, clearance] = result.findingTopics;
    expect(hard!.topicGuid).toBe(bcfFindingTopicGuidIn(ns, FINDINGS[0]!.id));
    expect(hard!.components).toEqual([
      { elementId: "fryer-1", globalId: ifc.report.globalIds["fryer-1"] },
      { elementId: "wall-1", globalId: ifc.report.globalIds["wall-1"] },
    ]);
    const topic = child(parseXml(text(`${hard!.topicGuid}/markup.bcf`)), "Topic")!;
    expect(topic.attrs).toMatchObject({ Guid: hard!.topicGuid, TopicType: "Clash", TopicStatus: "Open" });
    inSchemaOrder(topic, TOPIC_SEQUENCE, ["Title", "CreationDate", "CreationAuthor"]);
    expect(decode(child(topic, "Title")!.text)).toBe("Fryer K-2 runs into the partition wall");
    expect(decode(child(topic, "Priority")!.text)).toBe("Error");
    expect(child(child(topic, "Labels")!, "Label")!.text).toBe("clash-hard");
    const description = decode(child(topic, "Description")!.text);
    expect(description).toContain("Fix: Move the fryer 300 mm east.");
    expect(description).toContain("a 3 m box around the clash point");
    expect(description).toContain("on Level 1");

    const visinfo = parseXml(text(`${hard!.topicGuid}/viewpoint.bcfv`));
    expect(visinfo.attrs.Guid).toBe(hard!.viewpoint?.guid);
    inSchemaOrder(visinfo, ["Components", "OrthogonalCamera", "PerspectiveCamera", "Lines", "ClippingPlanes", "Bitmaps"], ["OrthogonalCamera"]);
    expect(child(child(visinfo, "Components")!, "Selection")!.children.map((c) => c.attrs.IfcGuid)).toEqual(hard!.components.map((c) => c.globalId));
    const camera = child(visinfo, "OrthogonalCamera")!;
    inSchemaOrder(camera, ORTHOGONAL_SEQUENCE, ORTHOGONAL_SEQUENCE);
    const xyz = (n: XmlNode) => ["X", "Y", "Z"].map((k) => Number(child(n, k)!.text));
    const eye = xyz(child(camera, "CameraViewPoint")!);
    const dir = xyz(child(camera, "CameraDirection")!);
    expect(Math.hypot(...dir)).toBeCloseTo(1, 8);
    // From the south-east, looking down at the clash point (0.3, 0, 0.45 m).
    expect(dir[0]).toBeLessThan(0);
    expect(dir[1]).toBeGreaterThan(0);
    expect(dir[2]).toBeLessThan(0);
    const t = -(eye[0]! - 0.3) / dir[0]!;
    expect(eye[1]! + t * dir[1]!).toBeCloseTo(0, 6);
    expect(eye[2]! + t * dir[2]!).toBeCloseTo(0.45, 6);
    expect(Number(child(camera, "ViewToWorldScale")!.text)).toBeGreaterThan(3);

    // No point: the camera looks at the panel's own box; the lost element is named; the linked duct keeps its GlobalId.
    expect(clearance!.viewpoint).toMatchObject({ aimedAt: "elements", camera: "orthogonal" });
    expect(clearance!.missingElementIds).toEqual(["gone-1"]);
    expect(clearance!.linked).toEqual([{ modelId: "mep-link", globalId: LINKED_GUID, name: "Duct D-7" }]);
    const vis2 = parseXml(text(`${clearance!.topicGuid}/viewpoint.bcfv`));
    expect(child(child(vis2, "Components")!, "Selection")!.children.map((c) => c.attrs.IfcGuid)).toEqual([ifc.report.globalIds["panel-p1"], LINKED_GUID]);
    const topic2 = child(parseXml(text(`${clearance!.topicGuid}/markup.bcf`)), "Topic")!;
    expect(topic2.attrs).toMatchObject({ TopicType: "Clearance" });
    expect(decode(child(topic2, "Description")!.text)).toContain("No longer in the model: gone-1.");
    expect(result.warnings).toEqual([expect.stringContaining("gone-1 is no longer in the model")]);

    const extensions = parseXml(text("extensions.xml"));
    inSchemaOrder(extensions, EXTENSIONS_SEQUENCE, []);
    expect(child(extensions, "Priorities")!.children.map((c) => c.text)).toEqual(["Error", "Warning"]);
    expect(child(extensions, "TopicLabels")!.children.map((c) => c.text)).toEqual(["clash-hard", "clearance-front"]);
    expect(child(extensions, "TopicTypes")!.children.map((c) => c.text)).toEqual(["Clash", "Clearance"]);

    // Same model, project, time and findings: the same bytes.
    expect(writeBcf({ model, project, timeStamp: TIME, findings: FINDINGS }).bytes).toEqual(result.bytes);
  });

  it("reads back through the import preview: each finding topic becomes a new question on its elements", () => {
    const model = syntheticModel();
    const { bytes } = writeBcf({ model, project, timeStamp: TIME, findings: FINDINGS });
    const plan = bcfImportPlan(model, readBcfFile(bytes), { projectId: PROJECT_ID });
    expect(plan.topics.map((t) => t.action)).toEqual(["create", "create"]);
    expect(plan.topics[0]!.elements.map((e) => e.elementId)).toEqual(["fryer-1", "wall-1"]);
    // The linked duct isn't in this model: named, never dropped.
    expect(plan.topics[1]!.unmatchedGlobalIds).toEqual([LINKED_GUID]);
  });

  it("goes through the export point with findings in the options, and refuses what it can't write, in words", () => {
    const model = syntheticModel();
    const out = exportTo(BCF_EXPORT_TARGET.id, { model, project, timeStamp: TIME, scope: { kind: "model" }, options: { findings: FINDINGS } });
    expect(out.row).toMatchObject({ target: "bcf", fileName: "0001-findings.bcf" });
    expect(BCF_EXPORT_TARGET.write({ model, project, timeStamp: TIME, scope: { kind: "model" }, options: { findings: FINDINGS } }).summary).toBe("2 BCF 3.0 finding topics with 3 IFC objects, 1 linked-model object and 2 viewpoints");
    expect(out.row.counts).toMatchObject({ topics: 2, components: 3, linked: 1, viewpoints: 2 });
    expect(() => exportTo(BCF_EXPORT_TARGET.id, { model, project, timeStamp: TIME, scope: { kind: "model" }, options: { findings: [] } })).toThrow(/1 to 500 check findings/);
    expect(() => exportTo(BCF_EXPORT_TARGET.id, { model, project, timeStamp: TIME, scope: { kind: "model" }, options: { findings: [{ id: "x" }] } })).toThrow(/check findings/);
    expect(() => writeBcf({ model, project, timeStamp: TIME, findings: FINDINGS, questions: ["Q-1"] })).toThrow(/questions or findings, not both/);
    expect(() => writeBcf({ model, project, timeStamp: TIME, findings: [FINDINGS[0]!, FINDINGS[0]!] })).toThrow(/listed twice/);
  });
});

it("G-984 agrees with the written viewpoint when walls share an imported id", () => {
  installFirstPartyAddOns();
  const base = syntheticModel();
  const wall = base.elements["wall-1"];
  if (wall?.kind !== "wall") throw new Error("Missing test wall");
  const provenance = { ifcGlobalId: LINKED_GUID, source: "import-1" };
  const a = { ...wall, provenance, start: { x: 3000, y: 0 }, end: { x: 3000, y: 2400 } };
  const b = { ...wall, provenance, id: asElementId("wall-2"), start: { x: 4700, y: 0 }, end: { x: 4700, y: 2400 } };
  const model = { ...base, elements: { ...base.elements, [a.id]: a, [b.id]: b } };
  const project = { id: "explicit-bcf-project", name: "Wall coordination" };
  const sheet = bcfClashTopicsSheetSpec(model, { options: { projectId: project.id, level: "Level 1", limit: 20 } });
  if ("refused" in sheet) throw new Error(sheet.refused);
  const rows = sheet.sections?.[0]?.rows ?? [];
  const clashes = rows.map((row) => row[4]).join(" ");
  expect(clashes).toContain(a.id);
  expect(clashes).toContain(b.id);
  const result = writeBcf({ model, project, timeStamp: TIME, findings: [{ ...FINDINGS[0]!, id: "walls", elementIds: [a.id, b.id] }] });
  const topic = result.findingTopics[0]!;
  const xml = new TextDecoder().decode(readStoredZip(result.bytes).get(`${topic.topicGuid}/viewpoint.bcfv`));
  const guids = child(child(parseXml(xml), "Components")!, "Selection")!.children.map((c) => c.attrs.IfcGuid);
  expect(new Set(guids).size).toBe(2);
  for (const guid of guids) expect(clashes).toContain(guid);
});
