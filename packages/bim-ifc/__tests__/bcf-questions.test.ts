/**
 * @jest-environment node
 *
 * #2273 first slice: questions as BCF 3.0 topics through the `bcf` export
 * target. One topic per question with its answers and replies as comments in
 * order, the subject elements as the GlobalIds the IFC export gives the same
 * model, a viewpoint from a saved 3D view the question names, and no private
 * note. Elements the IFC file doesn't hold, and ones the model lost, are named,
 * never dropped. The XML follows the order of the published BCF 3.0 schemas
 * (markup.xsd, visinfo.xsd), checked here element by element.
 */
import { commandSchema, executeCommand, withUpgradePolicy, type Actor, type Command, type ModelState } from "@permitzip/bim-kernel";
import { EXPORT_TARGET_POINT, exportTo } from "@permitzip/bim-kernel/formats";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { BCF_EXPORT_TARGET, exportIfc, readStoredZip, storedZip, writeBcf } from "../src";
import { PROJECT_ID, syntheticModel } from "./c5i-model";

const TIME = "2026-12-27T09:00:00Z";
const project = { id: PROJECT_ID, name: "Synthetic kitchen", number: "0001" };
const RAO: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };
const LEE: Actor = { id: "user-lee", name: "M. Lee", kind: "human" };

let clock = 0;
function run(m: ModelState, command: Command, actor: Actor = RAO): ModelState {
  clock += 1;
  const at = new Date(Date.UTC(2026, 11, 1, 9, 0, clock)).toISOString();
  const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command), { actorId: actor.id, actor, at }));
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}

/** The synthetic kitchen with two questions: Q-1 (answered, a reply, a private note, a saved 3D view) and Q-2 (open, no view, a subject the IFC file can't hold). */
function withQuestions(): ModelState {
  let m = syntheticModel();
  m = run(m, {
    type: "create_3d_view", viewId: "view-3d-bcf", name: "Fryer coordination", projection: "orthographic",
    camera: { eye: { x: 8000, y: -6000, z: 7000 }, target: { x: 2000, y: 1000, z: 1000 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 6000 },
  } as Command);
  m = run(m, {
    type: "add_question",
    questions: [
      { questionId: "q-fryer", number: "Q-1", text: "Can the fryer move 300 mm east?\nThe hood clears either way.", askOf: "Architect", anchor: { elementIds: ["fryer-1", "wall-1"], documentRefs: [{ kind: "view", id: "view-3d-bcf" }] } },
      { questionId: "q-panel", number: "Q-2", text: "Is panel P1 & the fryer type <fine>?", askOf: "Electrical", anchor: { elementIds: ["panel-p1", "pt-fryer"] } },
    ],
  } as Command);
  m = run(m, { type: "reply_question", questionId: "q-fryer", text: "Which side of the hood?" } as Command, LEE);
  m = run(m, { type: "answer_question", questionId: "q-fryer", answer: "Yes, 300 mm east is fine.", outcome: "clarification" } as Command, LEE);
  m = run(m, { type: "set_record_notes", recordId: "q-fryer", privateNote: { partyId: "firm-a", text: "SECRET fee talk" }, publicNote: "Raised at the kitchen review." } as Command);
  return m;
}

/** A tiny XML reader for our own files: element names, attributes, text, children. */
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

/** The children's names appear in the schema's sequence order, required ones present. */
function inSchemaOrder(n: XmlNode, sequence: readonly string[], required: readonly string[]): void {
  const names = n.children.map((c) => c.name);
  for (const name of names) expect(sequence).toContain(name);
  const positions = names.map((name) => sequence.indexOf(name));
  expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  for (const r of required) expect(names).toContain(r);
}
const TOPIC_SEQUENCE = ["ReferenceLinks", "Title", "Priority", "Index", "Labels", "CreationDate", "CreationAuthor", "ModifiedDate", "ModifiedAuthor", "DueDate", "AssignedTo", "Stage", "Description", "BimSnippet", "DocumentReferences", "RelatedTopics", "Comments", "Viewpoints"];
const COMMENT_SEQUENCE = ["Date", "Author", "Comment", "Viewpoint", "ModifiedDate", "ModifiedAuthor"];
const ORTHOGONAL_SEQUENCE = ["CameraViewPoint", "CameraDirection", "CameraUpVector", "ViewToWorldScale", "AspectRatio"];
const GUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const IFC_GUID = /^[0-9A-Za-z_$]{22}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

describe("#2273 questions as BCF 3.0 topics", () => {
  it("is a built-in export target beside IFC", () => {
    expect(activePackSet().items(EXPORT_TARGET_POINT)).toContain(BCF_EXPORT_TARGET);
    expect(BCF_EXPORT_TARGET).toMatchObject({ id: "bcf", label: "BCF 3.0", extension: ".bcf", scopes: ["model"] });
  });

  it("writes one topic per question: comments in order, GlobalIds of the IFC export, the saved camera, no private note", () => {
    const model = withQuestions();
    const result = writeBcf({ model, project, timeStamp: TIME });
    const files = readStoredZip(result.bytes);
    const text = (name: string) => new TextDecoder().decode(files.get(name));
    expect(parseXml(text("bcf.version")).attrs).toEqual({ VersionId: "3.0" });
    expect([...files.keys()].filter((n) => !n.includes("/"))).toEqual(["bcf.version", "extensions.xml"]);
    expect(result.topics.map((t) => t.number)).toEqual(["Q-1", "Q-2"]);
    const ifc = exportIfc({ model, project, timeStamp: TIME });
    expect(text("bcf.version")).not.toContain("SECRET");
    for (const [name, data] of files) expect(`${name}:${new TextDecoder().decode(data)}`).not.toContain("SECRET");

    const q1 = result.topics[0]!;
    expect(q1.topicGuid).toMatch(GUID);
    expect(files.has(`${q1.topicGuid}/`)).toBe(true);
    expect(q1.components).toEqual([
      { elementId: "fryer-1", globalId: ifc.report.globalIds["fryer-1"] },
      { elementId: "wall-1", globalId: ifc.report.globalIds["wall-1"] },
    ]);
    expect(q1.privateNotesLeftOut).toBe(1);
    const markup = parseXml(text(`${q1.topicGuid}/markup.bcf`));
    expect(markup.name).toBe("Markup");
    inSchemaOrder(markup, ["Header", "Topic"], ["Topic"]);
    const file = child(child(child(markup, "Header")!, "Files")!, "File")!;
    expect(file.attrs.IfcProject).toMatch(IFC_GUID);
    expect(ifc.text).toContain(`IFCPROJECT('${file.attrs.IfcProject}'`);
    const topic = child(markup, "Topic")!;
    expect(topic.attrs).toMatchObject({ Guid: q1.topicGuid, TopicType: "Question", TopicStatus: "Answered" });
    inSchemaOrder(topic, TOPIC_SEQUENCE, ["Title", "CreationDate", "CreationAuthor"]);
    expect(decode(child(topic, "Title")!.text)).toBe("Q-1 Can the fryer move 300 mm east?");
    expect(decode(child(topic, "CreationAuthor")!.text)).toBe("J. Rao");
    expect(decode(child(topic, "AssignedTo")!.text)).toBe("Architect");
    expect(child(topic, "CreationDate")!.text).toBe(TIME);
    const description = decode(child(topic, "Description")!.text);
    expect(description).toContain("The hood clears either way.");
    expect(description).toContain("Note: Raised at the kitchen review.");
    const comments = child(topic, "Comments")!.children;
    expect(comments.map((c) => decode(child(c, "Author")!.text))).toEqual(["M. Lee", "M. Lee"]);
    expect(comments.map((c) => decode(child(c, "Comment")!.text))).toEqual(["Which side of the hood?", "Answer (clarification): Yes, 300 mm east is fine."]);
    for (const c of comments) {
      inSchemaOrder(c, COMMENT_SEQUENCE, ["Date", "Author"]);
      expect(c.attrs.Guid).toMatch(GUID);
      expect(child(c, "Date")!.text).toMatch(DATE_TIME);
    }
    expect(child(comments[0]!, "Date")!.text < child(comments[1]!, "Date")!.text).toBe(true);

    const vp = child(child(topic, "Viewpoints")!, "ViewPoint")!;
    expect(vp.attrs.Guid).toBe(q1.viewpoint?.guid);
    expect(child(vp, "Viewpoint")!.text).toBe("viewpoint.bcfv");
    const visinfo = parseXml(text(`${q1.topicGuid}/viewpoint.bcfv`));
    expect(visinfo.attrs.Guid).toBe(q1.viewpoint?.guid);
    inSchemaOrder(visinfo, ["Components", "OrthogonalCamera", "PerspectiveCamera", "Lines", "ClippingPlanes", "Bitmaps"], ["OrthogonalCamera"]);
    const selection = child(child(visinfo, "Components")!, "Selection")!;
    expect(selection.children.map((c) => c.attrs.IfcGuid)).toEqual(q1.components.map((c) => c.globalId));
    const camera = child(visinfo, "OrthogonalCamera")!;
    inSchemaOrder(camera, ORTHOGONAL_SEQUENCE, ORTHOGONAL_SEQUENCE);
    const xyz = (n: XmlNode) => ["X", "Y", "Z"].map((k) => Number(child(n, k)!.text));
    expect(xyz(child(camera, "CameraViewPoint")!)).toEqual([8, -6, 7]);
    const dir = xyz(child(camera, "CameraDirection")!);
    expect(Math.hypot(...dir)).toBeCloseTo(1, 8);
    expect(dir[0]! / dir[1]!).toBeCloseTo(-6000 / 7000, 6);
    expect(Number(child(camera, "ViewToWorldScale")!.text)).toBe(6);
    expect(Number(child(camera, "AspectRatio")!.text)).toBeGreaterThan(0);

    // Q-2 has no saved 3D view: no viewpoint, its GlobalIds in the description, and the part type it names isn't in the IFC file.
    const q2 = result.topics[1]!;
    expect(q2.viewpoint).toBeNull();
    expect(files.has(`${q2.topicGuid}/viewpoint.bcfv`)).toBe(false);
    expect(q2.components).toEqual([{ elementId: "panel-p1", globalId: ifc.report.globalIds["panel-p1"] }]);
    expect(q2.notInIfc).toEqual(["pt-fryer"]);
    const t2 = child(parseXml(text(`${q2.topicGuid}/markup.bcf`)), "Topic")!;
    expect(t2.attrs).toMatchObject({ TopicStatus: "Open" });
    expect(child(t2, "Comments")).toBeUndefined();
    expect(decode(child(t2, "Title")!.text)).toBe("Q-2 Is panel P1 & the fryer type <fine>?");
    expect(decode(child(t2, "Description")!.text)).toContain(`Subject IFC objects: ${ifc.report.globalIds["panel-p1"]} (panel-p1).`);
    expect(decode(child(t2, "Description")!.text)).toContain("Not in the IFC file: pt-fryer.");
    expect(result.warnings).toContain("Q-2: pt-fryer isn't in the IFC file, so the topic names it by MutinyBIM id only.");

    const ext = parseXml(text("extensions.xml"));
    expect(child(ext, "TopicStatuses")!.children.map((c) => c.text)).toEqual(["Answered", "Open"]);
    expect(child(ext, "TopicTypes")!.children.map((c) => c.text)).toEqual(["Question"]);
  });

  it("is deterministic, and the same question keeps its topic GUID for the same project", () => {
    const model = withQuestions();
    const a = writeBcf({ model, project, timeStamp: TIME });
    const b = writeBcf({ model, project, timeStamp: TIME });
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
    const later = run(model, { type: "reply_question", questionId: "q-panel", text: "Checking." } as Command, LEE);
    const c = writeBcf({ model: later, project, timeStamp: "2026-12-28T09:00:00Z" });
    expect(c.topics.map((t) => t.topicGuid)).toEqual(a.topics.map((t) => t.topicGuid));
    const other = writeBcf({ model, project: { ...project, id: "another-project" }, timeStamp: TIME });
    expect(other.topics[0]!.topicGuid).not.toBe(a.topics[0]!.topicGuid);
  });

  it("names a subject the model lost, and a named question only; refuses an empty list, an unknown question and a model with none", () => {
    const model = run(withQuestions(), { type: "delete_elements", ids: ["wall-1"], policy: "disconnect" } as Command);
    const only = writeBcf({ model, project, timeStamp: TIME, questions: ["Q-1"] });
    expect(only.topics.map((t) => t.questionId)).toEqual(["q-fryer"]);
    expect(only.topics[0]!.missingElementIds).toEqual(["wall-1"]);
    expect(only.topics[0]!.components.map((c) => c.elementId)).toEqual(["fryer-1"]);
    expect(only.warnings).toContain("Q-1: wall-1 is no longer in the model.");
    const markup = new TextDecoder().decode(readStoredZip(only.bytes).get(`${only.topics[0]!.topicGuid}/markup.bcf`));
    expect(markup).toContain("No longer in the model: wall-1.");
    expect(() => writeBcf({ model, project, timeStamp: TIME, questions: [] })).toThrow("Name at least one question");
    expect(() => writeBcf({ model, project, timeStamp: TIME, questions: ["Q-1", "Q-9"] })).toThrow('No question in this model is "Q-9"');
    expect(() => writeBcf({ model: syntheticModel(), project, timeStamp: TIME })).toThrow("This model has no questions");
    expect(() => writeBcf({ model, project, timeStamp: "yesterday" })).toThrow("isn't an ISO 8601 date and time");
  });

  it("writes a perspective camera from a perspective view, and says why a 3D view with no shape gives no viewpoint", () => {
    let model = run(withQuestions(), { type: "set_3d_view_camera", viewId: "view-3d-bcf", projection: "perspective", camera: { eye: { x: 8000, y: -6000, z: 7000 }, target: { x: 2000, y: 1000, z: 1000 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 6000 } } as Command);
    const persp = writeBcf({ model, project, timeStamp: TIME, questions: ["q-fryer"] });
    const vis = new TextDecoder().decode(readStoredZip(persp.bytes).get(`${persp.topics[0]!.topicGuid}/viewpoint.bcfv`));
    expect(vis).toContain("<PerspectiveCamera>");
    expect(vis).toContain("<FieldOfView>50</FieldOfView>");
    // A camera looking from where it looks at: no direction.
    // The command refuses such a camera, so write the stored record as an older peer might have.
    const view = model.elements["view-3d-bcf"] as unknown as { props: Record<string, unknown> };
    model = { ...model, elements: { ...model.elements, "view-3d-bcf": { ...view, props: { ...view.props, camera3d: { eye: { x: 1, y: 1, z: 1 }, target: { x: 1, y: 1, z: 1 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 6000 } } } as never } };
    const none = writeBcf({ model, project, timeStamp: TIME, questions: ["q-fryer"] });
    expect(none.topics[0]!.viewpoint).toBeNull();
    expect(none.topics[0]!.viewpointProblem).toContain("no usable position or direction");
    expect(none.warnings.some((w) => w.startsWith("Q-1: no viewpoint."))).toBe(true);
  });

  it("goes through exportTo with options.questions, and refuses a scope other than the model", () => {
    const model = withQuestions();
    const via = exportTo("bcf", { model, project, timeStamp: TIME, scope: { kind: "model" }, options: { questions: ["Q-2"] } });
    expect(via.row).toMatchObject({ target: "bcf", targetLabel: "BCF 3.0", fileName: "0001-questions.bcf", mediaType: "application/x-bcf" });
    expect(via.row.counts).toMatchObject({ topics: 1, comments: 0, components: 1, viewpoints: 0 });
    expect(() => exportTo("bcf", { model, project, timeStamp: TIME, scope: { kind: "model" }, options: { questions: "Q-2" } })).toThrow("must be a list");
    expect(() => exportTo("bcf", { model, project, timeStamp: TIME, scope: { kind: "level", levelId: "lvl-1" as never } })).toThrow();
  });

  it("stores folder entries and reads back what it wrote", () => {
    const zip = storedZip([{ name: "a/" }, { name: "a/b.txt", data: new TextEncoder().encode("hello") }]);
    const back = readStoredZip(zip);
    expect([...back.keys()]).toEqual(["a/", "a/b.txt"]);
    expect(new TextDecoder().decode(back.get("a/b.txt"))).toBe("hello");
  });
});

it("writes the model coordinates of a point with no view or IFC subject", () => {
  const model = run(syntheticModel(), { type: "add_question", questions: [
    { questionId: "q-pin", number: "Q-3", text: "Can this stay?", askOf: "Engineer", anchor: { point: { levelId: "lvl-2", position: { x: -2350, y: 425.5 } } } },
  ] } as Command);
  const endOfDay = "2024-02-29T24:00:00Z";
  const result = writeBcf({ model: { ...model, settings: { ...model.settings, unitSystem: "metric" } }, project, timeStamp: endOfDay });
  const markup = new TextDecoder().decode(readStoredZip(result.bytes).get(`${result.topics[0]!.topicGuid}/markup.bcf`));
  expect(markup).toContain(`<CreationDate>${endOfDay}</CreationDate>`);
  expect(markup.replace(/\s/g, "")).toContain("PinonLevel2atmodelX-2350mm,Y425.5mm.");
  expect(markup).not.toContain("<Viewpoints>");
});

it("keeps an assumption alongside older answers, without exposing account-only identities", () => {
  let model = run(withQuestions(), { type: "answer_question", questionId: "q-fryer", answer: "Assume the hood moves too.", status: "assumed" } as Command);
  const actorId = "private-account-2273";
  for (const cmd of [
    { type: "add_question", questions: [{ questionId: "q-private", number: "Q-4", text: "Keep this?", askOf: "Team", anchor: { elementIds: ["fryer-1"] } }] },
    { type: "answer_question", questionId: "q-private", answer: "Please keep it.", outcome: "clarification" },
  ]) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(cmd), { actorId, at: TIME }));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const written = writeBcf({ model, project, timeStamp: TIME });
  const xml = [...readStoredZip(written.bytes).values()].map(bytes => new TextDecoder().decode(bytes)).join("\n");
  expect(xml).toContain("Yes, 300 mm east is fine.");
  expect(xml).toContain("Current assumption: Assume the hood moves too.");
  expect(xml).toContain("Please keep it.");
  expect(xml).not.toContain(actorId);
  for (const timeStamp of ["2026-02-30T21:00:00Z", "2026-12-26T21:00Z", "2026-12-26T21:00:00+14:01"]) {
    expect(() => writeBcf({ model, project, timeStamp })).toThrow("isn't an ISO 8601 date");
  }
});
