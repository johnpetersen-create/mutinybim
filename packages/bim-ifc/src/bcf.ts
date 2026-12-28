// SPDX-License-Identifier: Apache-2.0
import { bcfCommentGuidIn, bcfTopicGuidIn, bcfTopicPlans, isBcfDateTime, type BcfCameraPlan, type BcfTopicPlan, type ModelState } from "@permitzip/bim-kernel";
import type { ExportTargetDef, ExportTargetInput, ExportTargetOutput } from "@permitzip/bim-kernel/formats";
import { exportIfc } from "./export";
import { ifcProjectGlobalId, projectNamespace, uuidV5 } from "./guid";
import { storedZip, type StoredZipEntry } from "./stored-zip";

/**
 * Questions as BCF 3.0 topics (buildingSMART BIM Collaboration Format), the
 * `bcf` export target. The words come from the kernel (`bcfTopicPlans`, the
 * outside-audience projection: no private note is read). This writer adds:
 *
 * - the IFC GlobalIds the IFC writer gives the same model, project and time
 *   (it runs the IFC writer and reads its map, so an `ifc` export in the same
 *   run has the same ids). A subject element the IFC file doesn't hold is
 *   named on its topic and in the export's warnings, never dropped;
 * - topic, comment and viewpoint GUIDs: UUIDv5 in the project's namespace, as
 *   the IFC writer derives its own ids, so the same question exported again
 *   for the same project keeps its topic GUID (a later import can match it
 *   without storing anything on the question);
 * - one viewpoint per topic whose question names a saved 3D view. BCF 3.0
 *   needs a camera in every viewpoint, so a question without a saved 3D view
 *   gets no viewpoint, and its subject GlobalIds are listed in the topic's
 *   description instead.
 *
 * Deterministic: the same model, project, time and questions give the same bytes.
 */

const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const XML_ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
/** Text XML 1.0 can hold, escaped; a character it can't is replaced, never dropped. */
const esc = (text: string): string =>
  text
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "\uFFFD")
    .replace(/[&<>"']/g, (c) => XML_ESCAPES[c] ?? c);

/** BCF's own file names inside the ZIP. */
export const BCF_VERSION_FILE = "bcf.version";
export const BCF_EXTENSIONS_FILE = "extensions.xml";

export interface BcfWrittenTopic {
  readonly questionId: string;
  readonly number: string;
  readonly topicGuid: string;
  readonly title: string;
  readonly topicStatus: string;
  readonly comments: number;
  /** Subject elements with their IFC GlobalId, in the question's order. */
  readonly components: readonly { readonly elementId: string; readonly globalId: string }[];
  /** Subject elements the IFC file doesn't hold (a drawing, a record, or one its writer left out), and ones the model no longer has. */
  readonly notInIfc: readonly string[];
  readonly missingElementIds: readonly string[];
  /** The viewpoint's GUID and the view it came from, or null. */
  readonly viewpoint: { readonly guid: string; readonly viewId: string; readonly viewName: string; readonly camera: BcfCameraPlan["kind"] } | null;
  readonly viewpointProblem: string | null;
  readonly privateNotesLeftOut: number;
  readonly problems: readonly string[];
}

export interface BcfWriteInput {
  readonly model: ModelState;
  readonly project: ExportTargetInput["project"];
  /** ISO 8601. The writer never reads a clock: a date the model didn't record is this one. */
  readonly timeStamp: string;
  /** Question ids or numbers. Omitted: every question in the model. */
  readonly questions?: readonly string[];
}

export interface BcfWriteResult {
  readonly bytes: Uint8Array;
  readonly projectGlobalId: string;
  readonly topics: readonly BcfWrittenTopic[];
  readonly warnings: readonly string[];
}

const num = (v: number): string => (Object.is(v, -0) ? "0" : String(v));
const point = (name: string, [x, y, z]: readonly [number, number, number]) => `<${name}><X>${num(x)}</X><Y>${num(y)}</Y><Z>${num(z)}</Z></${name}>`;

function cameraXml(camera: BcfCameraPlan): string {
  const common = `${point("CameraViewPoint", camera.point)}${point("CameraDirection", camera.direction)}${point("CameraUpVector", camera.up)}`;
  return camera.kind === "orthogonal"
    ? `<OrthogonalCamera>${common}<ViewToWorldScale>${num(camera.viewToWorldScale)}</ViewToWorldScale><AspectRatio>${num(camera.aspectRatio)}</AspectRatio></OrthogonalCamera>`
    : `<PerspectiveCamera>${common}<FieldOfView>${num(camera.fieldOfView)}</FieldOfView><AspectRatio>${num(camera.aspectRatio)}</AspectRatio></PerspectiveCamera>`;
}

const optional = (name: string, value: string | null | undefined) => (value && value.trim() ? `<${name}>${esc(value.trim())}</${name}>` : "");

/** Writes the BCF 3.0 ZIP for the questions named (omitted: all). Throws, in words, when there is nothing to write. */
export function writeBcf(input: BcfWriteInput): BcfWriteResult {
  if (!isBcfDateTime(input.timeStamp)) throw new Error(`The export time ${JSON.stringify(input.timeStamp)} isn't an ISO 8601 date and time with a zone.`);
  const plans = bcfTopicPlans(input.model, input.questions === undefined ? {} : { questions: input.questions });
  if (plans.length === 0) throw new Error("This model has no questions, so there is no BCF topic to write. Ask one first (documents.addQuestion).");
  const ifc = exportIfc({ model: input.model, project: input.project, timeStamp: input.timeStamp });
  const globalIds = ifc.report.globalIds;
  const ns = projectNamespace(input.project.id);
  // The IfcProject's GlobalId, as the IFC writer gives it.
  const projectGlobalId = ifcProjectGlobalId(input.project.id);
  const entries: StoredZipEntry[] = [
    { name: BCF_VERSION_FILE, data: utf8(`${XML}\n<Version VersionId="3.0"/>\n`) },
  ];
  const topics: BcfWrittenTopic[] = [];
  const warnings: string[] = [];
  for (const plan of plans) {
    const written = topicFiles(plan, { ns, projectGlobalId, timeStamp: input.timeStamp, globalIdOf: (id) => (Object.hasOwn(globalIds, id) ? globalIds[id] : undefined) });
    entries.push(...written.entries);
    topics.push(written.topic);
    if (written.topic.notInIfc.length > 0) warnings.push(`${plan.number}: ${written.topic.notInIfc.join(", ")} ${written.topic.notInIfc.length === 1 ? "isn't" : "aren't"} in the IFC file, so the topic names ${written.topic.notInIfc.length === 1 ? "it" : "them"} by MutinyBIM id only.`);
    if (plan.missingElementIds.length > 0) warnings.push(`${plan.number}: ${plan.missingElementIds.join(", ")} ${plan.missingElementIds.length === 1 ? "is" : "are"} no longer in the model.`);
    if (plan.viewpointProblem) warnings.push(`${plan.number}: no viewpoint. ${plan.viewpointProblem}`);
    for (const p of plan.problems) warnings.push(`${plan.number}: ${p}`);
  }
  entries.splice(1, 0, { name: BCF_EXTENSIONS_FILE, data: utf8(extensionsXml(plans)) });
  return { bytes: storedZip(entries), projectGlobalId, topics, warnings };
}

const utf8 = (text: string) => new TextEncoder().encode(text);

/** The values this file uses, so a reader that checks topic types and statuses against `extensions.xml` accepts them. */
function extensionsXml(plans: readonly BcfTopicPlan[]): string {
  const list = (outer: string, inner: string, values: Iterable<string>) => {
    const sorted = [...new Set(values)].filter((v) => v.trim() !== "").sort();
    return sorted.length > 0 ? `<${outer}>${sorted.map((v) => `<${inner}>${esc(v)}</${inner}>`).join("")}</${outer}>` : "";
  };
  return `${XML}\n<Extensions>${list("TopicTypes", "TopicType", plans.map((p) => p.topicType))}${list("TopicStatuses", "TopicStatus", plans.map((p) => p.topicStatus))}${list("Users", "User", plans.flatMap((p) => [p.assignedTo, ...(p.creationAuthor ? [p.creationAuthor] : []), ...p.comments.map((c) => c.author)]))}${list("Stages", "Stage", plans.flatMap((p) => (p.stage ? [p.stage] : [])))}</Extensions>\n`;
}

interface TopicContext {
  readonly ns: string;
  readonly projectGlobalId: string;
  readonly timeStamp: string;
  readonly globalIdOf: (elementId: string) => string | undefined;
}

function topicFiles(plan: BcfTopicPlan, ctx: TopicContext): { readonly entries: StoredZipEntry[]; readonly topic: BcfWrittenTopic } {
  // The kernel's rule, so the import preview (`bcfImportPlan`) matches the topic back to its question.
  const topicGuid = bcfTopicGuidIn(ctx.ns, plan.questionId);
  const components: { elementId: string; globalId: string }[] = [];
  const notInIfc: string[] = [];
  for (const id of plan.elementIds) {
    const globalId = ctx.globalIdOf(id);
    if (globalId) components.push({ elementId: id, globalId });
    else notInIfc.push(id);
  }
  const viewpoint = plan.viewpoint ? { guid: uuidV5(ctx.ns, `bcf-viewpoint:${plan.questionId}:${plan.viewpoint.viewId}`), ...plan.viewpoint } : null;
  const subject: string[] = [];
  if (components.length > 0 && !viewpoint) subject.push(`Subject IFC objects: ${components.map((c) => `${c.globalId} (${c.elementId})`).join(", ")}.`);
  if (notInIfc.length > 0) subject.push(`Not in the IFC file: ${notInIfc.join(", ")}.`);
  if (plan.missingElementIds.length > 0) subject.push(`No longer in the model: ${plan.missingElementIds.join(", ")}.`);
  if (plan.viewpointProblem) subject.push(`No viewpoint: ${plan.viewpointProblem}`);
  if (plan.comments.some((c) => c.date === null)) subject.push(`Dates the model didn't record are the export time, ${ctx.timeStamp}.`);
  subject.push(`Topic dates: MutinyBIM doesn't store when a question was asked, so the creation date is the export time.`);
  const description = [plan.description, ...subject].join("\n");
  const comments = plan.comments.map((c) => {
    const guid = bcfCommentGuidIn(ctx.ns, c.recordId);
    return `<Comment Guid="${guid}"><Date>${esc(c.date ?? ctx.timeStamp)}</Date><Author>${esc(c.author)}</Author><Comment>${esc(c.text)}</Comment></Comment>`;
  }).join("");
  const markup = `${XML}
<Markup>
  <Header><Files><File IfcProject="${ctx.projectGlobalId}" IsExternal="true"/></Files></Header>
  <Topic Guid="${topicGuid}" TopicType="${esc(plan.topicType)}" TopicStatus="${esc(plan.topicStatus)}">
    <Title>${esc(plan.title)}</Title>
    <Labels><Label>${esc(plan.number)}</Label></Labels>
    <CreationDate>${esc(ctx.timeStamp)}</CreationDate>
    <CreationAuthor>${esc(plan.creationAuthor ?? "MutinyBIM")}</CreationAuthor>
    ${optional("AssignedTo", plan.assignedTo)}${optional("Stage", plan.stage)}
    <Description>${esc(description)}</Description>
    ${comments ? `<Comments>${comments}</Comments>` : ""}
    ${viewpoint ? `<Viewpoints><ViewPoint Guid="${viewpoint.guid}"><Viewpoint>viewpoint.bcfv</Viewpoint></ViewPoint></Viewpoints>` : ""}
  </Topic>
</Markup>
`;
  const entries: StoredZipEntry[] = [{ name: `${topicGuid}/` }, { name: `${topicGuid}/markup.bcf`, data: utf8(markup) }];
  if (viewpoint) {
    const selection = components.map((c) => `<Component IfcGuid="${c.globalId}"><OriginatingSystem>MutinyBIM</OriginatingSystem><AuthoringToolId>${esc(c.elementId)}</AuthoringToolId></Component>`).join("");
    const visinfo = `${XML}
<VisualizationInfo Guid="${viewpoint.guid}">
  <Components>${selection ? `<Selection>${selection}</Selection>` : ""}<Visibility DefaultVisibility="true"/></Components>
  ${cameraXml(viewpoint.camera)}
</VisualizationInfo>
`;
    entries.push({ name: `${topicGuid}/viewpoint.bcfv`, data: utf8(visinfo) });
  }
  return {
    entries,
    topic: {
      questionId: plan.questionId,
      number: plan.number,
      topicGuid,
      title: plan.title,
      topicStatus: plan.topicStatus,
      comments: plan.comments.length,
      components,
      notInIfc,
      missingElementIds: plan.missingElementIds,
      viewpoint: viewpoint ? { guid: viewpoint.guid, viewId: viewpoint.viewId, viewName: viewpoint.viewName, camera: viewpoint.camera.kind } : null,
      viewpointProblem: plan.viewpointProblem,
      privateNotesLeftOut: plan.privateNotesLeftOut,
      problems: plan.problems,
    },
  };
}

/** The questions a `bcf` export request names, read tolerantly from its options: undefined for all, a list otherwise. */
function questionsOption(options: ExportTargetInput["options"]): readonly string[] | undefined {
  const raw = options?.questions;
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || !raw.every((q): q is string => typeof q === "string")) throw new Error("A BCF export's questions must be a list of question ids or numbers.");
  return raw;
}

export interface BcfTargetOutput extends ExportTargetOutput {
  readonly topics: readonly BcfWrittenTopic[];
  readonly projectGlobalId: string;
}

/** `bcf`: the model's questions (or the ones named in `options.questions`) as BCF 3.0 topics. */
export const BCF_EXPORT_TARGET: ExportTargetDef<BcfTargetOutput> = {
  id: "bcf",
  label: "BCF 3.0",
  extension: ".bcf",
  mediaType: "application/x-bcf",
  scopes: ["model"],
  write: (input) => {
    const questions = questionsOption(input.options);
    const result = writeBcf({ model: input.model, project: input.project, timeStamp: input.timeStamp, ...(questions === undefined ? {} : { questions }) });
    const n = result.topics.length;
    const viewpoints = result.topics.filter((t) => t.viewpoint).length;
    const comments = result.topics.reduce((s, t) => s + t.comments, 0);
    const components = result.topics.reduce((s, t) => s + t.components.length, 0);
    const leftOut = result.topics.reduce((s, t) => s + t.privateNotesLeftOut, 0);
    return {
      bytes: result.bytes,
      fileName: input.fileName ?? `${input.project.number ?? input.project.name}-questions.bcf`,
      summary: `${n} BCF 3.0 topic${n === 1 ? "" : "s"} with ${comments} comment${comments === 1 ? "" : "s"}, ${components} IFC object${components === 1 ? "" : "s"} and ${viewpoints} viewpoint${viewpoints === 1 ? "" : "s"}${leftOut > 0 ? `; ${leftOut} private note${leftOut === 1 ? "" : "s"} left out` : ""}`,
      warnings: result.warnings,
      counts: { topics: n, comments, components, viewpoints, privateNotesLeftOut: leftOut },
      topics: result.topics,
      projectGlobalId: result.projectGlobalId,
    };
  },
};
