// SPDX-License-Identifier: Apache-2.0
import { IFC_GUID_PATTERN, importedIfcGlobalId, isIfcGuid, isUuid, projectNamespace, ifcProjectGlobalId, uuidToIfcGuid, derivedIfcGuid, uuidV5 } from "../ifc-ids";
import { elementValues } from "../store";
import type { ModelState } from "../types";
import type { Command } from "../commands";
import { BcfArchiveError, bcfEntryNameProblem, readBcfArchive } from "./bcf-archive";
import { isBcfDateTime } from "./bcf-topics";
import { child, childText, childrenNamed, parseXml, type XmlElement } from "./bcf-xml";
import { questionsIn } from "./element";
import { questionThread } from "./thread";
import { QUESTION_LIMITS, QUESTION_TYPES, type Question, type QuestionStatus } from "./types";

/**
 * Reading a BCF 3.0 file back (#2273): what each topic would do to this model,
 * before anything changes. Nothing here edits the model; `bcfImportCommands`
 * turns an approved plan into the ordinary question commands (a new question,
 * a reply), which go through the script preview and an approved apply.
 *
 * - A topic is matched to an existing question by its GUID: the one stored on
 *   a question an earlier import made (`externalRefs`, provider `bcf-topic`),
 *   or the one the `bcf` export gives that question in this project. A topic
 *   neither knows is a new question.
 * - Each component's IFC GlobalId is matched to a record by the rules the IFC
 *   writer uses to give one (`ifc-ids`): the GlobalId it was imported with,
 *   its UUID id compressed, or derived from its id in the project's
 *   namespace. A GlobalId no record has is named, never dropped; one that two
 *   records claim is named and used for neither.
 * - A matched question is never overwritten. New comments become replies;
 *   comments already in the thread (exported from it, or imported before) are
 *   named and left alone. A status or text the file changed is reported in
 *   words, not applied.
 * - Every entry the file can't give (a damaged XML file, a bad GUID, a date
 *   that isn't one, an entry name that isn't a safe path) is listed with why.
 */

/** `externalRefs` provider on a question made from a BCF topic; `ref` is the topic GUID in lower case. */
export const BCF_TOPIC_PROVIDER = "bcf-topic";
const BCF_COMMENT_PROVIDER = "bcf-comment";

/** The topic GUID the `bcf` export gives a question in a project namespace. */
export const bcfTopicGuidIn = (namespace: string, questionId: string): string => uuidV5(namespace, `bcf-topic:${questionId}`);
/** The comment GUID the `bcf` export gives an answer or reply record (`<question>#answer` for the answer stored on the question). */
export const bcfCommentGuidIn = (namespace: string, recordId: string): string => uuidV5(namespace, `bcf-comment:${recordId}`);

/** Limits on what one topic brings in. */
export const BCF_IMPORT_LIMITS = { maxTopics: 500, maxCommentsPerTopic: 200, maxComponentsPerTopic: 2000, maxViewpointsPerTopic: 50 } as const;

export interface BcfReadComment {
  readonly guid: string | null;
  /** XML Schema dateTime as the file wrote it, or null when it isn't one. */
  readonly date: string | null;
  readonly author: string | null;
  readonly text: string;
}

export interface BcfReadComponent {
  readonly globalId: string;
  /** The viewpoint file it came from and the list it was in. */
  readonly viewpoint: string;
  readonly from: "selection" | "visibility" | "coloring";
}

export interface BcfReadTopic {
  readonly guid: string;
  readonly title: string;
  readonly topicType: string | null;
  readonly topicStatus: string | null;
  readonly creationDate: string | null;
  readonly creationAuthor: string | null;
  readonly assignedTo: string | null;
  readonly stage: string | null;
  readonly description: string | null;
  readonly labels: readonly string[];
  readonly comments: readonly BcfReadComment[];
  /** Each GlobalId once, first place found. */
  readonly components: readonly BcfReadComponent[];
  /** The IfcProject GlobalIds its header names. */
  readonly ifcProjects: readonly string[];
  readonly viewpoints: number;
  /** What in this topic couldn't be read, in words. The topic is still read. */
  readonly problems: readonly string[];
}

export interface BcfFileRead {
  /** `VersionId` from bcf.version, or null when the file has none. */
  readonly version: string | null;
  readonly topics: readonly BcfReadTopic[];
  /** Entries and topics that couldn't be read, each with why. */
  readonly problems: readonly string[];
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROOT_FILES = new Set(["bcf.version", "extensions.xml", "project.bcfp", "documents.xml"]);
const utf8 = new TextDecoder("utf-8", { fatal: true });
const quoted = (s: string): string => JSON.stringify(s.length > 80 ? `${s.slice(0, 79)}…` : s);

function xmlOf(entries: ReadonlyMap<string, Uint8Array>, name: string): XmlElement {
  const data = entries.get(name);
  if (!data) throw new Error("it isn't in the file");
  let text: string;
  try {
    text = utf8.decode(data);
  } catch {
    throw new Error("it isn't UTF-8 text");
  }
  return parseXml(text);
}

/** Reads a BCF file's bytes. Throws, in words, only when the bytes aren't a readable ZIP; every other fault is listed in `problems`. */
export function readBcfFile(bytes: Uint8Array): BcfFileRead {
  const archive = readBcfArchive(bytes);
  return readBcfEntries(archive.entries, archive.problems);
}

/** Reads a BCF file from its unpacked entries (names as in the ZIP). */
export function readBcfEntries(entries: ReadonlyMap<string, Uint8Array>, earlier: readonly string[] = []): BcfFileRead {
  const problems = [...earlier];
  let version: string | null = null;
  if (entries.has("bcf.version")) {
    try {
      const root = xmlOf(entries, "bcf.version");
      version = root.name === "Version" ? (root.attributes.VersionId?.trim() || null) : null;
      if (root.name !== "Version") problems.push(`bcf.version has a <${root.name}> root, not <Version>, so the file doesn't say its BCF version.`);
    } catch (err) {
      problems.push(`bcf.version was not read: ${err instanceof Error ? err.message : String(err)}.`);
    }
  } else problems.push("The file has no bcf.version, so it doesn't say which BCF version it is. It is read as BCF 3.0.");
  if (version !== null && version !== "3.0") problems.push(`The file says it is BCF ${version}. This reader is for BCF 3.0; topics are read where their markup matches.`);

  const folders = new Map<string, string[]>();
  for (const name of [...entries.keys()].sort()) {
    const slash = name.indexOf("/");
    if (slash < 0) {
      if (!ROOT_FILES.has(name)) problems.push(`Entry ${quoted(name)} isn't part of a BCF file, so it was not read.`);
      continue;
    }
    const folder = name.slice(0, slash);
    const rest = name.slice(slash + 1);
    if (!GUID.test(folder)) {
      problems.push(`Entry ${quoted(name)} isn't in a topic folder (a topic folder is named by the topic's GUID), so it was not read.`);
      continue;
    }
    if (rest.includes("/")) {
      problems.push(`Entry ${quoted(name)} is in a folder inside a topic folder, which BCF doesn't have, so it was not read.`);
      continue;
    }
    folders.set(folder, [...(folders.get(folder) ?? []), rest]);
  }

  const topics: BcfReadTopic[] = [];
  const seenGuids = new Set<string>();
  for (const [folder, files] of folders) {
    if (!files.includes("markup.bcf")) {
      problems.push(`Topic folder ${folder} has no markup.bcf, so it was not read.`);
      continue;
    }
    if (topics.length >= BCF_IMPORT_LIMITS.maxTopics) {
      problems.push(`Topic folder ${folder} was not read: one file is read up to ${BCF_IMPORT_LIMITS.maxTopics} topics.`);
      continue;
    }
    let topic: BcfReadTopic;
    try {
      topic = readTopic(entries, folder, files);
    } catch (err) {
      problems.push(`Topic ${folder} was not read: ${folder}/markup.bcf ${err instanceof Error ? err.message : String(err)}.`);
      continue;
    }
    const key = topic.guid.toLowerCase();
    if (seenGuids.has(key)) {
      problems.push(`Topic folder ${folder} was not read: another folder already gave topic ${topic.guid}.`);
      continue;
    }
    seenGuids.add(key);
    topics.push(topic);
  }
  return { version, topics, problems };
}

function readTopic(entries: ReadonlyMap<string, Uint8Array>, folder: string, files: readonly string[]): BcfReadTopic {
  const markup = xmlOf(entries, `${folder}/markup.bcf`);
  if (markup.name !== "Markup") throw new Error(`has a <${markup.name}> root, not <Markup>`);
  const t = child(markup, "Topic");
  if (!t) throw new Error("has no <Topic>");
  const problems: string[] = [];
  const guid = t.attributes.Guid?.trim() ?? "";
  if (!GUID.test(guid)) throw new Error(`gives the topic GUID ${quoted(guid)}, which isn't a GUID`);
  if (guid.toLowerCase() !== folder.toLowerCase()) problems.push(`Its folder is ${folder} but its markup says topic ${guid}; the markup's GUID is used.`);
  const title = childText(t, "Title");
  if (!title) problems.push("It has no title.");
  const dateOf = (name: string): string | null => {
    const v = childText(t, name);
    if (v === null) return null;
    if (isBcfDateTime(v)) return v;
    problems.push(`Its ${name} ${quoted(v)} isn't an XML date and time with a zone, so it is left out.`);
    return null;
  };

  const header = child(markup, "Header");
  const fileNodes = [...childrenNamed(child(header, "Files"), "File"), ...childrenNamed(header, "File")];
  const ifcProjects: string[] = [];
  for (const f of fileNodes) {
    const p = f.attributes.IfcProject?.trim();
    if (!p) continue;
    if (isIfcGuid(p)) ifcProjects.includes(p) || ifcProjects.push(p);
    else problems.push(`Its header names the IFC project ${quoted(p)}, which isn't an IFC GlobalId.`);
  }

  // BCF 3.0 keeps comments in the topic; BCF 2.1 beside it.
  const commentNodes = [...childrenNamed(child(t, "Comments"), "Comment"), ...childrenNamed(markup, "Comment")];
  if (commentNodes.length > BCF_IMPORT_LIMITS.maxCommentsPerTopic) problems.push(`It has ${commentNodes.length} comments; the first ${BCF_IMPORT_LIMITS.maxCommentsPerTopic} are read.`);
  const comments: BcfReadComment[] = commentNodes.slice(0, BCF_IMPORT_LIMITS.maxCommentsPerTopic).map((c, i) => {
    const cg = c.attributes.Guid?.trim() ?? "";
    const okGuid = GUID.test(cg);
    if (!okGuid) problems.push(`Comment ${i + 1}'s GUID ${quoted(cg)} isn't a GUID.`);
    const rawDate = childText(c, "Date");
    const date = rawDate !== null && isBcfDateTime(rawDate) ? rawDate : null;
    if (rawDate === null) problems.push(`Comment ${i + 1} has no date.`);
    else if (date === null) problems.push(`Comment ${i + 1}'s date ${quoted(rawDate)} isn't an XML date and time with a zone.`);
    const text = childText(c, "Comment") ?? "";
    if (!text) problems.push(`Comment ${i + 1} has no text.`);
    return { guid: okGuid ? cg.toLowerCase() : null, date, author: childText(c, "Author"), text };
  });

  // Viewpoints: the files the markup lists (BCF 2.1 files without a list use viewpoint.bcfv).
  const listed: string[] = [];
  // BCF 3.0: <Topic><Viewpoints><ViewPoint>; BCF 2.1: <Markup><Viewpoints> per viewpoint.
  for (const vp of [...childrenNamed(t, "Viewpoints").flatMap((v) => childrenNamed(v, "ViewPoint")), ...childrenNamed(markup, "Viewpoints")]) {
    const file = childText(vp, "Viewpoint");
    if (!file) continue;
    const bad = bcfEntryNameProblem(file) ?? (file.includes("/") ? "its name is a path, not a file in the topic folder" : null);
    if (bad) problems.push(`Viewpoint ${quoted(file)} was not read: ${bad}.`);
    else if (!files.includes(file)) problems.push(`Viewpoint ${quoted(file)} is listed but isn't in the topic folder.`);
    else if (!listed.includes(file)) listed.push(file);
  }
  if (listed.length === 0 && files.includes("viewpoint.bcfv")) listed.push("viewpoint.bcfv");
  for (const f of files) if (f.toLowerCase().endsWith(".bcfv") && !listed.includes(f)) problems.push(`Viewpoint ${quoted(f)} is in the folder but the markup doesn't list it, so it was not read.`);
  if (listed.length > BCF_IMPORT_LIMITS.maxViewpointsPerTopic) problems.push(`It lists ${listed.length} viewpoints; the first ${BCF_IMPORT_LIMITS.maxViewpointsPerTopic} are read.`);

  const components: BcfReadComponent[] = [];
  const seen = new Set<string>();
  let viewpoints = 0;
  let cut = false;
  for (const file of listed.slice(0, BCF_IMPORT_LIMITS.maxViewpointsPerTopic)) {
    let vis: XmlElement;
    try {
      vis = xmlOf(entries, `${folder}/${file}`);
      if (vis.name !== "VisualizationInfo") throw new Error(`has a <${vis.name}> root, not <VisualizationInfo>`);
    } catch (err) {
      problems.push(`Viewpoint ${quoted(file)} was not read: ${err instanceof Error ? err.message : String(err)}.`);
      continue;
    }
    viewpoints += 1;
    const comps = child(vis, "Components");
    // BCF 3.0 visinfo.xsd: DefaultVisibility defaults to false. Exceptions
    // invert it for this viewpoint only. A hidden id must not reserve its
    // place in the topic-wide set before another viewpoint selects it.
    const visibility = child(comps, "Visibility");
    const mode = visibility?.attributes.DefaultVisibility?.trim() ?? "false";
    const visibleByDefault = mode === "true" || mode === "1";
    const known = visibleByDefault || mode === "false" || mode === "0";
    if (!known) problems.push(`Viewpoint ${quoted(file)} has an invalid DefaultVisibility. Its visibility exceptions were ignored.`);
    const exceptions = childrenNamed(child(visibility, "Exceptions"), "Component");
    const exceptionIds = new Set(exceptions.map((c) => c.attributes.IfcGuid?.trim()));

    const lists: [BcfReadComponent["from"], readonly XmlElement[]][] = [
      ["selection", childrenNamed(child(comps, "Selection"), "Component")],
      ["visibility", known && !visibleByDefault ? exceptions : []],
      ["coloring", childrenNamed(child(comps, "Coloring"), "Color").flatMap((c) => childrenNamed(c.children.find((x) => x.name === "Components") ?? c, "Component"))],
    ];
    for (const [from, nodes] of lists) {
      for (const node of nodes) {
        const raw = node.attributes.IfcGuid?.trim() ?? "";
        if (!raw) continue;
        if (!IFC_GUID_PATTERN.test(raw)) {
          problems.push(`Viewpoint ${quoted(file)} names the component ${quoted(raw)}, which isn't an IFC GlobalId.`);
          continue;
        }
        if (visibility && known && visibleByDefault === exceptionIds.has(raw)) continue;
        if (seen.has(raw)) continue;
        if (components.length >= BCF_IMPORT_LIMITS.maxComponentsPerTopic) {
          cut = true;
          continue;
        }
        seen.add(raw);
        components.push({ globalId: raw, viewpoint: file, from });
      }
    }
  }
  if (cut) problems.push(`It names more than ${BCF_IMPORT_LIMITS.maxComponentsPerTopic} components; the first ${BCF_IMPORT_LIMITS.maxComponentsPerTopic} are read.`);

  return {
    guid: guid.toLowerCase(),
    title: title ?? "",
    topicType: t.attributes.TopicType?.trim() || null,
    topicStatus: t.attributes.TopicStatus?.trim() || null,
    creationDate: dateOf("CreationDate"),
    creationAuthor: childText(t, "CreationAuthor"),
    assignedTo: childText(t, "AssignedTo"),
    stage: childText(t, "Stage"),
    description: childText(t, "Description"),
    // BCF 3.0: <Labels><Label>; BCF 2.1: one <Labels> per label.
    labels: childrenNamed(t, "Labels").flatMap((l) => (l.children.length > 0 ? childrenNamed(l, "Label").map((x) => x.text.trim()) : [l.text.trim()])).filter((l) => l !== ""),
    comments,
    components,
    ifcProjects,
    viewpoints,
    problems,
  };
}

// ---------------------------------------------------------------------------
// The preview.

export interface BcfImportOptions {
  /**
   * The project id the IFC and BCF exports used, so GlobalIds derived from
   * record ids and the export's own topic GUIDs can be matched. Absent: the
   * model id (what the tool server's exports use when no project is named).
   */
  readonly projectId?: string;
}

export interface BcfImportElement {
  readonly globalId: string;
  readonly elementId: string;
  readonly kind: string;
}

export interface BcfImportComment {
  readonly guid: string | null;
  readonly date: string | null;
  readonly author: string | null;
  readonly text: string;
  /** The reply an apply writes for it. */
  readonly replyText: string;
  /** The answer or reply already in the thread that this comment is (exported from it, or imported before), or null when it is new. */
  readonly inModel: string | null;
  /** True when an earlier comment in this topic already says the same, so an apply writes it once. */
  readonly repeat: boolean;
}

export type BcfImportAction = "create" | "reply" | "nothing" | "refused";

export interface BcfImportTopic {
  readonly topicGuid: string;
  readonly title: string;
  readonly topicType: string | null;
  readonly topicStatus: string | null;
  readonly assignedTo: string | null;
  readonly creationAuthor: string | null;
  readonly creationDate: string | null;
  readonly description: string | null;
  /** The existing question it maps to, and how; null for a new question. */
  readonly question: { readonly questionId: string; readonly number: string; readonly by: "stored topic GUID" | "export topic GUID" } | null;
  /** What an apply does: make a new question, add new comments as replies, nothing new, or nothing because it can't. */
  readonly action: BcfImportAction;
  /** Why, in words. */
  readonly why: string;
  readonly comments: readonly BcfImportComment[];
  /** Components matched to records in this model. */
  readonly elements: readonly BcfImportElement[];
  /** GlobalIds no record in this model has. */
  readonly unmatchedGlobalIds: readonly string[];
  /** GlobalIds two or more records claim, so neither is used. */
  readonly ambiguousGlobalIds: readonly { readonly globalId: string; readonly elementIds: readonly string[] }[];
  /** What the file says that differs from the question and is not applied (a status), in words. */
  readonly differences: readonly string[];
  readonly viewpoints: number;
  /** What in this topic couldn't be read, in words. */
  readonly problems: readonly string[];
}

export interface BcfImportPlan {
  readonly version: string | null;
  /** The project id the GlobalIds and topic GUIDs were matched in. */
  readonly projectId: string;
  /** The IfcProject GlobalIds the file names, and whether this project gives one of them. */
  readonly fileProjects: readonly string[];
  readonly projectMatch: "same" | "other" | "not named";
  readonly topics: readonly BcfImportTopic[];
  /** Every GlobalId the file names that no record in this model has, once, in file order. */
  readonly unmatchedGlobalIds: readonly string[];
  /** File-level problems: entries and topics that couldn't be read, the version, the project. */
  readonly problems: readonly string[];
  readonly counts: { readonly topics: number; readonly existing: number; readonly create: number; readonly refused: number; readonly newComments: number; readonly unmatchedGlobalIds: number };
}

const live = (el: object | undefined): boolean => el !== undefined && Reflect.get(el, "deleted") !== true;

/** Reply text for a comment: who and when in the file, then what it says, in at most 2000 characters. */
function replyTextOf(c: BcfReadComment): string {
  const head = `${c.author ?? "Unnamed author"} in BCF${c.date ? `, ${c.date}` : ""}: `;
  const full = head + (c.text || "(no text)");
  return full.length <= 2000 ? full : `${full.slice(0, 1999).trimEnd()}…`;
}

const STATUS_OF: Readonly<Record<string, QuestionStatus>> = {
  open: "open", answered: "answered", assumed: "assumed", withdrawn: "withdrawn", declined: "declined", "not in scope": "not_in_scope", not_in_scope: "not_in_scope",
};

/**
 * What a BCF file would do to this model, topic by topic, without changing
 * it. `file` is what `readBcfFile` read.
 */
export function bcfImportPlan(model: Pick<ModelState, "elements" | "modelId">, file: BcfFileRead, options: BcfImportOptions = {}): BcfImportPlan {
  const projectId = (options.projectId ?? model.modelId ?? "").trim() || "model";
  const ns = projectNamespace(projectId);
  const problems = [...file.problems];
  const fileProjects = [...new Set(file.topics.flatMap((t) => t.ifcProjects))];
  const ours = ifcProjectGlobalId(projectId);
  const projectMatch = fileProjects.length === 0 ? "not named" : fileProjects.includes(ours) ? "same" : "other";
  if (projectMatch === "other") {
    problems.push(`The file is about IFC project ${fileProjects.join(", ")}; project "${projectId}" exports as ${ours}. GlobalIds made from record ids and this model's own topic GUIDs only match in the same project: name its id with projectId if the IFC file came from this model under another project.`);
  }

  // GlobalId -> records, by the IFC writer's rules.
  const byGlobalId = new Map<string, string[]>();
  const claim = (g: string, id: string) => {
    const list = byGlobalId.get(g);
    if (!list) byGlobalId.set(g, [id]);
    else if (!list.includes(id)) list.push(id);
  };
  const wanted = new Set(file.topics.flatMap((t) => t.components.map((c) => c.globalId)));
  if (wanted.size > 0) {
    for (const el of elementValues(model.elements)) {
      if (!live(el)) continue;
      const imported = importedIfcGlobalId(el);
      if (imported && wanted.has(imported)) claim(imported, el.id);
      const own = isUuid(el.id) ? uuidToIfcGuid(el.id) : derivedIfcGuid(ns, `element:${el.id}`);
      if (wanted.has(own)) claim(own, el.id);
    }
  }

  // Topic GUID -> questions.
  const questions = questionsIn(model.elements).filter(live);
  const stored = new Map<string, Question[]>();
  const exported = new Map<string, Question>();
  for (const q of questions) {
    for (const r of q.externalRefs ?? []) {
      if (r.provider !== BCF_TOPIC_PROVIDER) continue;
      const k = r.ref.trim().toLowerCase();
      stored.set(k, [...(stored.get(k) ?? []).filter((x) => x.id !== q.id), q]);
    }
    exported.set(bcfTopicGuidIn(ns, q.id), q);
  }

  const unmatchedAll = new Set<string>();
  const topics: BcfImportTopic[] = file.topics.map((t) => {
    const elements: BcfImportElement[] = [];
    const unmatched: string[] = [];
    const ambiguous: { globalId: string; elementIds: string[] }[] = [];
    for (const c of t.components) {
      const ids = byGlobalId.get(c.globalId) ?? [];
      if (ids.length === 0) {
        unmatched.push(c.globalId);
        unmatchedAll.add(c.globalId);
      } else if (ids.length > 1) ambiguous.push({ globalId: c.globalId, elementIds: [...ids].sort() });
      else if (ids[0] !== undefined) elements.push({ globalId: c.globalId, elementId: ids[0], kind: model.elements[ids[0]]?.kind ?? "record" });
    }
    const base = {
      topicGuid: t.guid, title: t.title, topicType: t.topicType, topicStatus: t.topicStatus, assignedTo: t.assignedTo,
      creationAuthor: t.creationAuthor, creationDate: t.creationDate, description: t.description, elements, unmatchedGlobalIds: unmatched, ambiguousGlobalIds: ambiguous,
      viewpoints: t.viewpoints, problems: t.problems,
    };
    const storedHits = stored.get(t.guid) ?? [];
    if (storedHits.length > 1) {
      return {
        ...base, question: null, action: "refused" as const, differences: [],
        why: `Two questions say they came from this topic (${storedHits.map((q) => q.number).join(", ")}), so its comments can't be given to one. Remove the topic GUID from all but one of them.`,
        comments: t.comments.map((c) => ({ ...c, replyText: replyTextOf(c), inModel: null, repeat: false })),
      };
    }
    const byExport = exported.get(t.guid);
    const hit = storedHits[0] ? { q: storedHits[0], by: "stored topic GUID" as const } : byExport ? { q: byExport, by: "export topic GUID" as const } : null;
    const seenText = new Set<string>();
    const seenGuids = new Set<string>();
    const repeated = (reply: string, guid: string | null) => {
      const known = seenText.has(reply) || (guid !== null && seenGuids.has(guid));
      seenText.add(reply);
      if (guid) seenGuids.add(guid);
      return known;
    };
    if (!hit) {
      const comments = t.comments.map((c) => {
        const replyText = replyTextOf(c);
        const repeat = repeated(replyText, c.guid);
        return { ...c, replyText, inModel: null, repeat };
      });
      if (elements.length === 0) {
        const why = t.components.length === 0
          ? "It names no IFC object, and a new question needs a subject element in this model. Ask it with documents.addQuestion and name the element."
          : `None of its IFC objects is in this model (${[...unmatched, ...ambiguous.map((a) => a.globalId)].join(", ")}), and a new question needs a subject element here. Ask it with documents.addQuestion and name the element.`;
        return { ...base, question: null, action: "refused" as const, why, comments, differences: [] };
      }
      const count = new Set(elements.map((el) => el.elementId)).size;
      const budget = QUESTION_LIMITS.text - unresolvedText(base).length;
      if (count > QUESTION_LIMITS.subjects || budget < 1) {
        const why = count > QUESTION_LIMITS.subjects
          ? `This topic has ${count} subjects. A question holds at most ${QUESTION_LIMITS.subjects}. Split the topic before importing it.`
          : "The unmatched IFC object IDs cannot all fit in one question. Split the topic before importing it.";
        return { ...base, question: null, action: "refused" as const, why, comments, differences: [], problems: [...base.problems, why] };
      }
      if (topicText(base).length > budget) base.problems = [...base.problems, "The question text will be shortened to fit. All unmatched IFC object IDs are retained."];
      return { ...base, question: null, action: "create" as const, why: `No question here has topic ${t.guid}, so it becomes a new question on ${elements.map((e) => e.elementId).join(", ")}${comments.length ? `, with ${comments.filter((c) => !c.repeat).length} repl${comments.filter((c) => !c.repeat).length === 1 ? "y" : "ies"}` : ""}.`, comments, differences: [] };
    }

    // An existing question: never overwritten, only replied to.
    const q = hit.q;
    const thread = questionThread(model.elements, q.id)?.entries ?? [];
    const byGuid = new Map<string, string>([[bcfCommentGuidIn(ns, `${q.id}#answer`), `${q.id}#answer`]]);
    const byText = new Map<string, string>();
    for (const e of thread) {
      byGuid.set(bcfCommentGuidIn(ns, e.id), e.id);
      if (e.kind === "reply") {
        for (const source of e.record.reply.externalRefs ?? []) {
          if (source.provider === BCF_COMMENT_PROVIDER) byGuid.set(source.ref.toLowerCase(), e.id);
        }
      }
      const said = e.kind === "reply" ? e.record.reply.text : e.record.answer.text;
      if (said.trim()) byText.set(said.trim(), e.id);
    }
    const comments = t.comments.map((c) => {
      const replyText = replyTextOf(c);
      const inModel = (c.guid ? byGuid.get(c.guid) : undefined) ?? byText.get(replyText) ?? byText.get(c.text.trim()) ?? null;
      const repeat = repeated(replyText, c.guid) && inModel === null;
      return { ...c, replyText, inModel, repeat };
    });
    const differences: string[] = [];
    if (t.topicStatus) {
      const said = STATUS_OF[t.topicStatus.trim().toLowerCase()];
      if (said !== q.status) differences.push(`The file says ${t.topicStatus}; ${q.number} stays ${q.status.replace(/_/g, " ")}. Answer, decline or withdraw it here to change that.`);
    }
    const fresh = comments.filter((c) => c.inModel === null && !c.repeat).length;
    const known = comments.length - fresh;
    const why = fresh > 0
      ? `${q.number} has topic ${t.guid} (${hit.by}); ${fresh} new comment${fresh === 1 ? "" : "s"} become${fresh === 1 ? "s" : ""} replies${known ? `, ${known} ${known === 1 ? "is" : "are"} already in its thread` : ""}.`
      : `${q.number} has topic ${t.guid} (${hit.by}); every comment is already in its thread, so nothing changes.`;
    return { ...base, question: { questionId: q.id, number: q.number, by: hit.by }, action: fresh > 0 ? "reply" as const : "nothing" as const, why, comments, differences };
  });

  return {
    version: file.version, projectId, fileProjects, projectMatch, topics, unmatchedGlobalIds: [...unmatchedAll], problems,
    counts: {
      topics: topics.length,
      existing: topics.filter((t) => t.question !== null).length,
      create: topics.filter((t) => t.action === "create").length,
      refused: topics.filter((t) => t.action === "refused").length,
      newComments: topics.filter((t) => t.action === "create" || t.action === "reply").reduce((n, t) => n + t.comments.filter((c) => c.inModel === null && !c.repeat).length, 0),
      unmatchedGlobalIds: unmatchedAll.size,
    },
  };
}

const TYPE_OF: Readonly<Record<string, (typeof QUESTION_TYPES)[number]>> = { question: "question", assumption: "assumption", "field verify": "field_verify", field_verify: "field_verify" };

const cut = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

type ImportedQuestionText = Pick<BcfImportTopic, "title" | "topicGuid" | "description" | "unmatchedGlobalIds" | "ambiguousGlobalIds">;

function topicText(t: ImportedQuestionText): string {
  return [t.title || `BCF topic ${t.topicGuid}`, ...(t.description ? [t.description] : [])].join("\n");
}

function unresolvedText(t: ImportedQuestionText): string {
  const ids = [...t.unmatchedGlobalIds, ...t.ambiguousGlobalIds.map((a) => a.globalId)];
  return ids.length ? `\nIFC objects not matched in this model: ${ids.join(", ")}.` : "";
}

/** Reserve all unresolved IDs before shortening the topic prose. */
export function bcfQuestionText(t: ImportedQuestionText): string {
  const suffix = unresolvedText(t);
  if (suffix.length >= QUESTION_LIMITS.text) throw new BcfArchiveError("Split the topic so its unmatched IFC object IDs fit in a question.");
  return cut(topicText(t), QUESTION_LIMITS.text - suffix.length) + suffix;
}

/**
 * The commands that apply a plan: for each topic to create, `add_question`
 * (subjects: its matched elements; the topic GUID kept in `externalRefs`) and
 * a reply per new comment; for each matched topic, a reply per new comment.
 * Nothing else: a matched question's text, status and subjects are left as
 * they are. `topics` limits it to some topic GUIDs (default all).
 */
export function bcfImportCommands(plan: BcfImportPlan, newQuestionId: (topicGuid: string) => string, topics?: ReadonlySet<string>): Command[] {
  const out: Command[] = [];
  for (const t of plan.topics) {
    if (topics && !topics.has(t.topicGuid)) continue;
    const fresh = t.comments.filter((c) => c.inModel === null && !c.repeat);
    const questionId = t.action === "create" ? newQuestionId(t.topicGuid) : t.question?.questionId;
    if (questionId === undefined) continue;
    if (t.action === "create") {
      const type = TYPE_OF[t.topicType?.trim().toLowerCase() ?? ""];
      out.push({
        type: "add_question",
        questions: [{
          questionId,
          ...(type ? { type } : {}),
          text: bcfQuestionText(t),
          askOf: cut(t.assignedTo?.trim() || "Not assigned in the BCF file", 60),
          anchor: { elementIds: [...new Set(t.elements.map((e) => e.elementId))] },
          externalRefs: [{ provider: BCF_TOPIC_PROVIDER, ref: t.topicGuid }],
        }],
      } as Command);
    } else if (t.action !== "reply" || !t.question) continue;
    for (const c of fresh) {
      out.push({
        type: "reply_question", questionId, text: c.replyText,
        ...(c.guid ? { externalRefs: [{ provider: BCF_COMMENT_PROVIDER, ref: c.guid }] } : {}),
      } as Command);
    }
  }
  return out;
}

/** Reads the bytes and plans the import in one step. Throws a `BcfArchiveError` when the bytes aren't a readable ZIP. */
export function previewBcfImport(model: Pick<ModelState, "elements" | "modelId">, bytes: Uint8Array, options: BcfImportOptions = {}): { readonly file: BcfFileRead; readonly plan: BcfImportPlan } {
  const file = readBcfFile(bytes);
  return { file, plan: bcfImportPlan(model, file, options) };
}

export { BcfArchiveError };
