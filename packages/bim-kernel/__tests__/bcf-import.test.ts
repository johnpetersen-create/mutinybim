/**
 * @jest-environment node
 *
 * #2273: reading a BCF 3.0 file back into a preview. The ZIP container and its
 * XML are untrusted: sizes, entry paths, DEFLATE data and DTDs are checked,
 * and every entry that can't be read is named, not dropped. Topics match
 * questions by GUID (stored by an earlier import, or the export's own);
 * components match records by the IFC writer's GlobalId rules; unmatched and
 * ambiguous GlobalIds are named. A matched question is only ever replied to.
 */
import { deflateRawSync } from "node:zlib";
import {
  BCF_ARCHIVE_LIMITS, BCF_TOPIC_PROVIDER, bcfQuestionText, bcfCommentGuidIn, bcfImportCommands, bcfImportPlan, bcfTopicGuidIn, commandSchema, derivedIfcGuid,
  executeCommand, ifcProjectGlobalId, projectNamespace, readBcfArchive, readBcfEntries, readBcfFile, uuidToIfcGuid, withUpgradePolicy,
  type Actor, type Command, type ModelState,
} from "../src";
import { floor } from "./g7-fixtures";

const RAO: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };
let clock = 0;
function run(m: ModelState, command: Command): ModelState {
  clock += 1;
  const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command), { actorId: RAO.id, actor: RAO, at: new Date(Date.UTC(2026, 11, 2, 9, 0, clock)).toISOString() }));
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}

const PROJECT = "proj-bcf-import";
const NS = projectNamespace(PROJECT);
const gid = (elementId: string) => derivedIfcGuid(NS, `element:${elementId}`);
const NOT_HERE = "3Kx9o1zZ0000000000000A";

function model(): ModelState {
  let m = floor("bcf-import");
  m = run(m, { type: "add_question", questions: [{ questionId: "q-a", number: "RFI-7", text: "Is office 101 an office?", askOf: "Architect", anchor: { elementIds: ["S101"] } }] } as Command);
  m = run(m, { type: "reply_question", questionId: "q-a", text: "Checking with the client." } as Command);
  return m;
}

// --- a test ZIP writer: stored or DEFLATE entries, any name.
interface Entry { name: string; data?: Uint8Array | string; method?: 0 | 8; declaredSize?: number; flags?: number }
const enc = new TextEncoder();
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) {
    c ^= x;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}
function zip(entries: readonly Entry[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let off = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const data = typeof e.data === "string" ? enc.encode(e.data) : e.data ?? new Uint8Array(0);
    const method = e.method ?? 8;
    const packed = method === 8 ? new Uint8Array(deflateRawSync(data)) : data;
    const size = e.declaredSize ?? data.length;
    const crc = crc32(data);
    const flags = (e.flags ?? 0) | 0x0800;
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, flags, true); lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, packed.length, true); lv.setUint32(22, size, true); lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const c = new Uint8Array(46 + name.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, flags, true); cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, packed.length, true); cv.setUint32(24, size, true); cv.setUint16(28, name.length, true); cv.setUint32(42, off, true);
    c.set(name, 46);
    parts.push(local, packed);
    central.push(c);
    off += local.length + packed.length;
  }
  const dirSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true); ev.setUint32(12, dirSize, true); ev.setUint32(16, off, true);
  const out = new Uint8Array(off + dirSize + 22);
  let at = 0;
  for (const p of [...parts, ...central, end]) { out.set(p, at); at += p.length; }
  return out;
}

const VERSION = '<?xml version="1.0" encoding="UTF-8"?><Version VersionId="3.0"/>';
const T_KNOWN = bcfTopicGuidIn(NS, "q-a");
const T_NEW = "11111111-2222-4333-8444-555555555555";
const T_NOWHERE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function markup(guid: string, opts: { title?: string; status?: string; comments?: string; viewpoint?: boolean; project?: string; extra?: string } = {}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Markup xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Header><Files><File IfcProject="${opts.project ?? ifcProjectGlobalId(PROJECT)}" IsExternal="true"/></Files></Header>
  <Topic Guid="${guid}" TopicType="Issue" TopicStatus="${opts.status ?? "Open"}">
    <Title>${opts.title ?? "A topic"}</Title>
    <CreationDate>2026-12-20T10:00:00Z</CreationDate>
    <CreationAuthor>consultant@example.com</CreationAuthor>
    <AssignedTo>Architect</AssignedTo>
    <Description>From the coordination tool &amp; its review.</Description>
    ${opts.comments ? `<Comments>${opts.comments}</Comments>` : ""}
    ${opts.viewpoint ? '<Viewpoints><ViewPoint Guid="99999999-2222-4333-8444-555555555555"><Viewpoint>viewpoint.bcfv</Viewpoint></ViewPoint></Viewpoints>' : ""}
    ${opts.extra ?? ""}
  </Topic>
</Markup>`;
}
const comment = (guid: string, text: string, date = "2026-12-21T09:00:00+01:00", author = "K. Ito") =>
  `<Comment Guid="${guid}"><Date>${date}</Date><Author>${author}</Author><Comment>${text}</Comment></Comment>`;
const visinfo = (ids: readonly string[]) => `<?xml version="1.0" encoding="UTF-8"?>
<VisualizationInfo Guid="99999999-2222-4333-8444-555555555555"><Components><Selection>${ids.map((g) => `<Component IfcGuid="${g}"/>`).join("")}</Selection><Visibility DefaultVisibility="true"/></Components>
<OrthogonalCamera><CameraViewPoint><X>0</X><Y>0</Y><Z>10</Z></CameraViewPoint><CameraDirection><X>0</X><Y>0</Y><Z>-1</Z></CameraDirection><CameraUpVector><X>0</X><Y>1</Y><Z>0</Z></CameraUpVector><ViewToWorldScale>10</ViewToWorldScale><AspectRatio>1.5</AspectRatio></OrthogonalCamera></VisualizationInfo>`;

describe("#2273 BCF archive: untrusted ZIP", () => {
  it("inflates DEFLATE entries (fixed, dynamic and stored blocks) to the same bytes", () => {
    const text = Array.from({ length: 4000 }, (_, i) => `<Comment n="${i}">${"wall ".repeat(i % 17)}</Comment>`).join("\n");
    const random = new Uint8Array(70_000).map((_, i) => (Math.imul(i, 2654435761) >>> 24) & 0xff);
    const bytes = zip([{ name: "a.txt", data: text }, { name: "b.bin", data: random }, { name: "c.txt", data: "x" }, { name: "d.txt", data: "", method: 0 }]);
    const read = readBcfArchive(bytes);
    expect(read.problems).toEqual([]);
    expect(new TextDecoder().decode(read.entries.get("a.txt"))).toBe(text);
    expect(Buffer.from(read.entries.get("b.bin")!).equals(Buffer.from(random))).toBe(true);
    expect(read.entries.get("d.txt")).toHaveLength(0);
  });

  it("names unsafe entry paths and doubled names, and reads the rest", () => {
    const read = readBcfArchive(zip([
      { name: "../evil.txt", data: "x" }, { name: "/abs.txt", data: "x" }, { name: "C:/win.txt", data: "x" }, { name: "a\\b.txt", data: "x" },
      { name: "a//b.txt", data: "x" }, { name: "a/./b.txt", data: "x" }, { name: "ok.txt", data: "fine" }, { name: "OK.txt", data: "again" }, { name: "bad\u0001.txt", data: "x" },
    ]));
    expect([...read.entries.keys()]).toEqual(["ok.txt"]);
    const words = read.problems.join("\n");
    for (const why of ['"../evil.txt" was not read: its name has a ".." or "." segment', '"/abs.txt" was not read: its name is an absolute path', '"C:/win.txt" was not read: its name starts with a drive letter',
      "its name has a backslash", '"a//b.txt" was not read: its name has an empty segment', '"a/./b.txt"', '"OK.txt" was not read: the archive names it twice', "its name has a control character"]) expect(words).toContain(why);
  });

  it("refuses an entry that unpacks past its declared size or the limit, before making the bytes", () => {
    const bomb = new Uint8Array(3 * 1024 * 1024);
    const read = readBcfArchive(zip([
      { name: "bomb.xml", data: bomb, declaredSize: 1000 },
      { name: "huge.xml", data: "x", declaredSize: BCF_ARCHIVE_LIMITS.maxEntryBytes + 1 },
      { name: "kept.xml", data: "<a/>" },
    ]));
    expect([...read.entries.keys()]).toEqual(["kept.xml"]);
    expect(read.problems.join("\n")).toContain('"bomb.xml" was not read: it unpacks to more than the 1000 bytes the ZIP directory says');
    expect(read.problems.join("\n")).toContain(`"huge.xml" was not read: it unpacks to ${BCF_ARCHIVE_LIMITS.maxEntryBytes + 1} bytes, over the`);
  });

  it("accounts for work on rejected entries before decoding another entry", () => {
    const { maxTotalBytes, maxEntryBytes } = BCF_ARCHIVE_LIMITS;
    const rejected = Array.from({ length: maxTotalBytes / maxEntryBytes }, (_, i) => ({ name: `item-${i}.xml`, data: "x", declaredSize: maxEntryBytes }));
    const result = readBcfArchive(zip([...rejected, { name: "extra.xml", data: "extra" }]));
    expect(result.entries.size).toBe(0);
    expect(result.problems.at(-1)).toContain("the archive would unpack to more than");
  });

  it("names encrypted and damaged entries; throws only for what isn't a ZIP", () => {
    const good = zip([{ name: "x.txt", data: "hello hello hello", method: 0 }]);
    const damaged = good.slice();
    damaged[37] = damaged[37]! ^ 0xff; // inside the stored data
    expect(readBcfArchive(damaged).problems).toEqual(['Entry "x.txt" was not read: its checksum doesn\'t match, so it is damaged.']);
    expect(readBcfArchive(zip([{ name: "e.txt", data: "x", flags: 1 }])).problems).toEqual(['Entry "e.txt" was not read: it is encrypted.']);
    expect(() => readBcfArchive(new Uint8Array(10))).toThrow("too short to be a ZIP");
    expect(() => readBcfArchive(enc.encode("not a zip at all, just some text here"))).toThrow("no ZIP directory");
    expect(() => readBcfArchive(new Uint8Array(BCF_ARCHIVE_LIMITS.maxArchiveBytes + 1))).toThrow("at most");
    expect(() => readBcfArchive(good.subarray(0, good.length - 5))).toThrow("no ZIP directory");
  });
});

describe("#2273 BCF file: markup and viewpoints", () => {
  it("refuses a DTD (no entity expansion) and names XML it can't read, still reading the other topics", () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]><Markup><Topic Guid="${T_NEW}"><Title>&lol2;</Title></Topic></Markup>`;
    const file = readBcfFile(zip([
      { name: "bcf.version", data: VERSION },
      { name: `${T_NEW}/markup.bcf`, data: bomb },
      { name: `${T_NOWHERE}/markup.bcf`, data: "<Markup><Topic Guid=" },
      { name: `${T_KNOWN}/markup.bcf`, data: markup(T_KNOWN, { title: "Ok &#x41;" }) },
      { name: "stray.txt", data: "x" },
      { name: "not-a-guid/markup.bcf", data: "x" },
      { name: "22222222-2222-4333-8444-555555555555/notes.txt", data: "x" },
    ]));
    expect(file.version).toBe("3.0");
    expect(file.topics.map((t) => [t.guid, t.title])).toEqual([[T_KNOWN, "Ok A"]]);
    const words = file.problems.join("\n");
    expect(words).toContain(`Topic ${T_NEW} was not read: ${T_NEW}/markup.bcf it has a document type declaration, which isn't read`);
    expect(words).toContain(`Topic ${T_NOWHERE} was not read`);
    expect(words).toContain('Entry "stray.txt" isn\'t part of a BCF file');
    expect(words).toContain('Entry "not-a-guid/markup.bcf" isn\'t in a topic folder');
    expect(words).toContain("Topic folder 22222222-2222-4333-8444-555555555555 has no markup.bcf");
  });

  it("names bad GUIDs, dates, GlobalIds and viewpoint paths inside a topic without dropping the topic", () => {
    const file = readBcfEntries(new Map([
      ["bcf.version", enc.encode(VERSION)],
      [`${T_NEW}/markup.bcf`, enc.encode(markup(T_NEW, {
        viewpoint: true,
        comments: comment("not-a-guid", "One", "yesterday") + comment("33333333-2222-4333-8444-555555555555", "Two"),
        extra: '<Viewpoints><ViewPoint Guid="99999999-2222-4333-8444-555555555556"><Viewpoint>../../escape.bcfv</Viewpoint></ViewPoint></Viewpoints>',
      }))],
      [`${T_NEW}/viewpoint.bcfv`, enc.encode(visinfo([gid("S101"), "not-an-ifc-guid", gid("S101")]))],
      [`${T_NEW}/orphan.bcfv`, enc.encode(visinfo([]))],
    ]));
    const [t] = file.topics;
    expect(t).toMatchObject({ guid: T_NEW, viewpoints: 1, components: [{ globalId: gid("S101"), viewpoint: "viewpoint.bcfv", from: "selection" }] });
    expect(t!.comments).toEqual([
      { guid: null, date: null, author: "K. Ito", text: "One" },
      { guid: "33333333-2222-4333-8444-555555555555", date: "2026-12-21T09:00:00+01:00", author: "K. Ito", text: "Two" },
    ]);
    const words = t!.problems.join("\n");
    expect(words).toContain(`Comment 1's GUID "not-a-guid" isn't a GUID.`);
    expect(words).toContain(`Comment 1's date "yesterday" isn't an XML date and time with a zone.`);
    expect(words).toContain(`names the component "not-an-ifc-guid", which isn't an IFC GlobalId.`);
    expect(words).toContain(`Viewpoint "../../escape.bcfv" was not read: its name has a ".." or "." segment.`);
    expect(words).toContain(`Viewpoint "orphan.bcfv" is in the folder but the markup doesn't list it`);
  });

  it("says when bcf.version is missing or another version", () => {
    expect(readBcfEntries(new Map()).problems).toEqual(["The file has no bcf.version, so it doesn't say which BCF version it is. It is read as BCF 3.0."]);
    expect(readBcfEntries(new Map([["bcf.version", enc.encode('<Version VersionId="2.1"/>')]])).problems.join(" ")).toContain("The file says it is BCF 2.1.");
  });
});

describe("#2273 BCF import plan", () => {
  function file(topics: [string, string, string?][] = []) {
    const entries = new Map<string, Uint8Array>([["bcf.version", enc.encode(VERSION)]]);
    for (const [guid, xml, vis] of topics) {
      entries.set(`${guid}/markup.bcf`, enc.encode(xml));
      if (vis) entries.set(`${guid}/viewpoint.bcfv`, enc.encode(vis));
    }
    return readBcfEntries(entries);
  }

  it("keeps hidden exceptions out of both the preview and the imported anchors", () => {
    const m = model();
    const xml = markup(T_NEW, { viewpoint: true });
    const view = (ids: string[], mode: string) => visinfo(ids).replace('<Visibility DefaultVisibility="true"/>',
      '<Visibility' + mode + '><Exceptions><Component IfcGuid="' + gid("S102") + '"/></Exceptions></Visibility>');
    for (const mode of [' DefaultVisibility="true"', ' DefaultVisibility="1"']) {
      const f = file([[T_NEW, xml, view([gid("S101"), gid("S102")], mode)]]);
      const plan = bcfImportPlan(m, f, { projectId: PROJECT });
      expect(plan.topics[0]?.elements.map((e) => e.elementId)).toEqual(["S101"]);
      const commands = bcfImportCommands(plan, () => "q-visible");
      expect(commands[0]).toMatchObject({ questions: [{ anchor: { elementIds: ["S101"] } }] });
      expect(file([[T_NEW, xml, view([], mode)]]).topics[0]?.components).toEqual([]);
    }
    for (const mode of ["", ' DefaultVisibility="false"', ' DefaultVisibility="0"']) {
      expect(file([[T_NEW, xml, view([], mode)]]).topics[0]?.components.map((c) => c.globalId)).toEqual([gid("S102")]);
    }
    const second = '<ViewPoint Guid="99999999-2222-4333-8444-555555555556"><Viewpoint>second.bcfv</Viewpoint></ViewPoint>';
    const archive = new Map([
      ["bcf.version", enc.encode(VERSION)],
      [T_NEW + "/markup.bcf", enc.encode(xml.replace("</Viewpoints>", second + "</Viewpoints>"))],
      [T_NEW + "/viewpoint.bcfv", enc.encode(view([], ' DefaultVisibility="true"'))],
      [T_NEW + "/second.bcfv", enc.encode(visinfo([gid("S102")]))],
    ]);
    expect(readBcfEntries(archive).topics[0]?.components).toEqual([{ globalId: gid("S102"), viewpoint: "second.bcfv", from: "selection" }]);
  });

  it("matches a topic to its question by the export's GUID; comments already in the thread are named, new ones become replies; a status is reported, not applied", () => {
    const m = model();
    const reply = Object.values(m.elements).find((e) => (e.kind as string) === "question_reply")!;
    const f = file([[T_KNOWN, markup(T_KNOWN, {
      status: "Closed",
      comments: comment(bcfCommentGuidIn(NS, reply.id), "Checking with the client.") + comment("44444444-2222-4333-8444-555555555555", "Yes, an office.") + comment("55555555-2222-4333-8444-555555555555", "Yes, an office."),
    })]]);
    const plan = bcfImportPlan(m, f, { projectId: PROJECT });
    expect(plan.projectMatch).toBe("same");
    const [t] = plan.topics;
    expect(t).toMatchObject({ question: { questionId: "q-a", number: "RFI-7", by: "export topic GUID" }, action: "reply" });
    expect(t!.comments.map((c) => [c.inModel, c.repeat])).toEqual([[reply.id, false], [null, false], [null, true]]);
    expect(t!.differences).toEqual(["The file says Closed; RFI-7 stays open. Answer, decline or withdraw it here to change that."]);
    const commands = bcfImportCommands(plan, () => "unused");
    expect(commands).toEqual([{ type: "reply_question", questionId: "q-a", text: "K. Ito in BCF, 2026-12-21T09:00:00+01:00: Yes, an office.", externalRefs: [{ provider: "bcf-comment", ref: "44444444-2222-4333-8444-555555555555" }] }]);
    // Applied, the same file again changes nothing.
    const after = commands.reduce(run, m);
    const again = bcfImportPlan(after, f, { projectId: PROJECT });
    expect(again.topics[0]).toMatchObject({ action: "nothing" });
    expect(bcfImportCommands(again, () => "unused")).toEqual([]);
  });

  it("makes a new question from a topic whose components are here, keeps its GUID, names the GlobalIds that aren't, and matches it next time by the stored GUID", () => {
    const m = model();
    const f = file([[T_NEW, markup(T_NEW, { title: "Door clash", viewpoint: true, comments: comment("66666666-2222-4333-8444-555555555555", "Please check.") }), visinfo([gid("S102"), NOT_HERE])]]);
    const plan = bcfImportPlan(m, f, { projectId: PROJECT });
    const [t] = plan.topics;
    expect(t).toMatchObject({ question: null, action: "create", elements: [{ globalId: gid("S102"), elementId: "S102" }], unmatchedGlobalIds: [NOT_HERE] });
    expect(plan.unmatchedGlobalIds).toEqual([NOT_HERE]);
    expect(plan.counts).toMatchObject({ topics: 1, create: 1, newComments: 1, unmatchedGlobalIds: 1 });
    const commands = bcfImportCommands(plan, (g) => `q-bcf-${g.slice(0, 8)}`);
    expect(commands[0]).toMatchObject({
      type: "add_question",
      questions: [{ questionId: "q-bcf-11111111", text: `Door clash\nFrom the coordination tool & its review.\nIFC objects not matched in this model: ${NOT_HERE}.`, askOf: "Architect", anchor: { elementIds: ["S102"] }, externalRefs: [{ provider: BCF_TOPIC_PROVIDER, ref: T_NEW }] }],
    });
    expect(commands[1]).toEqual({ type: "reply_question", questionId: "q-bcf-11111111", text: "K. Ito in BCF, 2026-12-21T09:00:00+01:00: Please check.", externalRefs: [{ provider: "bcf-comment", ref: "66666666-2222-4333-8444-555555555555" }] });
    const after = commands.reduce(run, m);
    const again = bcfImportPlan(after, f, { projectId: PROJECT });
    expect(again.topics[0]).toMatchObject({ action: "nothing", question: { questionId: "q-bcf-11111111", by: "stored topic GUID" } });
  });

  it("refuses a new topic with no subject here, in words, naming its GlobalIds; a deleted element's GlobalId is unmatched", () => {
    let m = model();
    m = run(m, { type: "delete_elements", ids: ["S102"], policy: "disconnect" } as Command);
    const f = file([
      [T_NEW, markup(T_NEW, { viewpoint: true }), visinfo([gid("S102")])],
      [T_NOWHERE, markup(T_NOWHERE)],
    ]);
    const plan = bcfImportPlan(m, f, { projectId: PROJECT });
    expect(plan.topics.map((t) => t.action)).toEqual(["refused", "refused"]);
    expect(plan.topics[0]!.why).toContain(`None of its IFC objects is in this model (${gid("S102")})`);
    expect(plan.topics[1]!.why).toContain("It names no IFC object");
    expect(bcfImportCommands(plan, () => "x")).toEqual([]);
  });

  it("recognises a corrected third-party comment by its source GUID", () => {
    const original = model();
    const source = "88888888-2222-4333-8444-555555555555";
    const plan = (m: ModelState, text: string) => bcfImportPlan(m, file([[T_NEW, markup(T_NEW, { viewpoint: true, comments: comment(source, text) }), visinfo([gid("S102")])]]), { projectId: PROJECT });
    const applied = bcfImportCommands(plan(original, "Check this."), () => "q-checked").reduce(run, original);
    expect(plan(applied, "Check this wall.").topics[0]?.action).toBe("nothing");
  });

  it("reserves space for missing IDs and refuses an overfull anchor before any edit", () => {
    const original = model();
    const long = markup(T_NEW, { viewpoint: true }).replace("From the coordination tool &amp; its review.", "x".repeat(1200));
    const [topic] = bcfImportPlan(original, file([[T_NEW, long, visinfo([gid("S102"), NOT_HERE])]]), { projectId: PROJECT }).topics;
    expect(topic?.action).toBe("create");
    expect(bcfQuestionText(topic!)).toContain(NOT_HERE);
    expect(bcfQuestionText(topic!).length).toBeLessThanOrEqual(1000);
    const ids = Array.from({ length: 201 }, (_, i) => `room-${i}`);
    const elements = Object.fromEntries(ids.map((id) => [id, { ...original.elements.S101!, id }]));
    const overfull = file([[T_NEW, markup(T_NEW, { viewpoint: true }), visinfo(ids.map(gid))]]);
    const plan = bcfImportPlan({ ...original, elements } as ModelState, overfull, { projectId: PROJECT });
    expect(plan.topics[0]?.action).toBe("refused");
    expect(plan.topics[0]?.why).toContain("201 subjects");
    expect(bcfImportCommands(plan, () => "unused")).toEqual([]);
  });

  it("names a GlobalId two records claim and uses it for neither; matches a UUID id whatever the project", () => {
    const m0 = model();
    const s101 = m0.elements.S101!;
    const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const dup = "2O2Fr$t4X7Zf8NOew3FLOH";
    const m: ModelState = {
      ...m0,
      elements: {
        ...m0.elements,
        S101: { ...s101, provenance: { ifcGlobalId: dup } } as never,
        S102: { ...m0.elements.S102!, provenance: { ifcGlobalId: dup } } as never,
        [uuid]: { ...s101, id: uuid } as never,
      },
    };
    const f = file([[T_NEW, markup(T_NEW, { viewpoint: true, project: "1111111111111111111111" }), visinfo([dup, uuidToIfcGuid(uuid)])]]);
    const plan = bcfImportPlan(m, f, { projectId: "some-other-project" });
    expect(plan.projectMatch).toBe("other");
    expect(plan.problems.join(" ")).toContain('project "some-other-project" exports as');
    expect(plan.topics[0]).toMatchObject({ action: "create", elements: [{ elementId: uuid }], ambiguousGlobalIds: [{ globalId: dup, elementIds: ["S101", "S102"] }] });
  });

  it("refuses to pick between two questions that both stored the topic GUID", () => {
    let m = model();
    m = run(m, { type: "add_question", questions: [
      { questionId: "q-x", number: "Q-1", text: "x", askOf: "A", anchor: { elementIds: ["S101"] }, externalRefs: [{ provider: BCF_TOPIC_PROVIDER, ref: T_NEW }] },
      { questionId: "q-y", number: "Q-2", text: "y", askOf: "A", anchor: { elementIds: ["S101"] }, externalRefs: [{ provider: BCF_TOPIC_PROVIDER, ref: T_NEW.toUpperCase() }] },
    ] } as Command);
    const plan = bcfImportPlan(m, file([[T_NEW, markup(T_NEW, { comments: comment("77777777-2222-4333-8444-555555555555", "Hi") })]]), { projectId: PROJECT });
    expect(plan.topics[0]).toMatchObject({ action: "refused", question: null });
    expect(plan.topics[0]!.why).toContain("Two questions say they came from this topic (Q-1, Q-2)");
  });

  it("without projectId uses the model id; an empty file plans nothing", () => {
    const m = model();
    const guid = bcfTopicGuidIn(projectNamespace(m.modelId), "q-a");
    const plan = bcfImportPlan(m, file([[guid, markup(guid, { project: ifcProjectGlobalId(m.modelId) })]]));
    expect(plan).toMatchObject({ projectId: m.modelId, projectMatch: "same" });
    expect(plan.topics[0]!.question?.questionId).toBe("q-a");
    expect(bcfImportPlan(m, file())).toMatchObject({ topics: [], counts: { topics: 0 } });
  });
});
