// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { fineLengthText, unitSystemOf } from "../display-units";
import { authorWords } from "../authorship/author";
import type { AuthorRef } from "../authorship/types";
import { projectModelForAudience } from "../graph/audience-projection";
import type { ModelState } from "../types";
import { cameraFrame, cameraWindow, viewCamera3d, viewCropBox3d, type CropBox3d, type View3dCamera } from "../view3d";
import { questionAt, questionsIn } from "./element";
import { questionThread, type QuestionThreadEntry } from "./thread";
import type { Question } from "./types";

/**
 * What a BCF topic says about one question (buildingSMART BIM Collaboration
 * Format 3.0), before any file is written. The kernel owns the words; the
 * writer (`bim-ifc`'s `bcf` export target) adds the IFC GlobalIds the IFC
 * export gives the same model, the topic GUIDs and the ZIP.
 *
 * Only what an outside reader may see goes in: the model is read through the
 * outside-audience projection (`projectModelForAudience`, no reader party), so
 * no private note is ever read, and only how many were left out is counted.
 * An author is named by display name only, never by account id.
 *
 * Nothing is dropped quietly. A subject element the model no longer has, a
 * date that isn't one, a referenced view that can't give a camera: each is
 * listed on its topic, and the topic is still written.
 */

/** At most this many topics in one plan (one BCF file). */
export const MAX_BCF_TOPICS = 500;

type Triple = readonly [number, number, number];

/** A BCF camera in the IFC file's axes: metres, x east, y north, z up (the IFC writer places geometry in model coordinates). */
export type BcfCameraPlan =
  | { readonly kind: "orthogonal"; readonly point: Triple; readonly direction: Triple; readonly up: Triple; readonly viewToWorldScale: number; readonly aspectRatio: number }
  | { readonly kind: "perspective"; readonly point: Triple; readonly direction: Triple; readonly up: Triple; readonly fieldOfView: number; readonly aspectRatio: number };

export interface BcfViewpointPlan {
  /** The saved 3D view the question names (`anchor.documentRefs`). */
  readonly viewId: string;
  readonly viewName: string;
  readonly camera: BcfCameraPlan;
}

export interface BcfCommentPlan {
  /** The answer or reply record it comes from (`<question>#answer` for an answer stored on the question itself). */
  readonly recordId: string;
  /** ISO 8601, or null when the record has no readable date (the writer uses the export time and the topic says so). */
  readonly date: string | null;
  readonly author: string;
  readonly text: string;
}

export interface BcfTopicPlan {
  readonly questionId: string;
  readonly number: string;
  readonly title: string;
  /** BCF TopicType: the question's type in words ("Question", "Assumption", "Field verify", or a workflow's own type). */
  readonly topicType: string;
  /** BCF TopicStatus: the question's status in words ("Open", "Answered"...). */
  readonly topicStatus: string;
  /** Who asked, by display name; null when the question doesn't say. */
  readonly creationAuthor: string | null;
  /** Who it is asked of, in the question's words. */
  readonly assignedTo: string;
  /** The phase it is wanted by (`closeBy`), or null. */
  readonly stage: string | null;
  readonly description: string;
  /** Answers and replies, oldest first. */
  readonly comments: readonly BcfCommentPlan[];
  /** The subject elements the model still has, in the question's order. */
  readonly elementIds: readonly string[];
  /** Subject element ids the model doesn't have (deleted, or never there). Listed in the topic, never dropped. */
  readonly missingElementIds: readonly string[];
  /** Sheets, views and details the question names, in words. */
  readonly documents: readonly string[];
  /** The camera of the first saved 3D view the question names, or null. */
  readonly viewpoint: BcfViewpointPlan | null;
  /** Why a 3D view the question names gives no viewpoint; null when it does or names none. */
  readonly viewpointProblem: string | null;
  /** Private notes on the question and its answers that were left out (a count, never the text). */
  readonly privateNotesLeftOut: number;
  /** Anything read that didn't fit BCF as stored (an unreadable date), in words. */
  readonly problems: readonly string[];
}

export interface BcfTopicsOptions {
  /**
   * The questions, by id or number ("RFI-104"). Omitted: every question in
   * the model, by number. An empty list is refused: name at least one.
   */
  readonly questions?: readonly string[];
}

const TYPE_WORDS: Readonly<Record<string, string>> = { question: "Question", assumption: "Assumption", field_verify: "Field verify" };
const STATUS_WORDS: Readonly<Record<string, string>> = {
  open: "Open", answered: "Answered", assumed: "Assumed", withdrawn: "Withdrawn", declined: "Declined", not_in_scope: "Not in scope",
};

/** An open value in words: the known ones named, a workflow's own as it wrote it, underscores as spaces. */
function words(map: Readonly<Record<string, string>>, value: string): string {
  return map[value] ?? (value.replace(/_/g, " ").trim() || value);
}

/** xs:dateTime as BCF readers parse it: a date, `T`, a time, and a zone. */
// Check real calendar days (including leap days), then XML Schema's tighter
// clock and timezone syntax. Date.parse normalises e.g. 30 February into March.
const ISO_DATE_TIME = z.iso.datetime({ offset: true });
const BCF_CLOCK = /T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;

export function isBcfDateTime(value: unknown): value is string {
  if (typeof value !== "string" || value.startsWith("0000-") || !BCF_CLOCK.test(value)) return false;
  // XML Schema also permits 24:00:00 at the end of the stated day. Check
  // that day's calendar and zone with Zod, retaining the original timestamp.
  const clock = value.replace(/T24:00:00(?:\.0+)?(?=Z|[+-])/, "T00:00:00");
  return ISO_DATE_TIME.safeParse(clock).success;
}

/** A person by display name (an agent: "<agent> (agent for <person>)"); null when no display name was recorded. Never the account id. */
function displayNameOf(author: AuthorRef | undefined): string | null {
  if (!author?.displayName?.trim()) return author?.onBehalfOf?.displayName?.trim() ? `Agent for ${author.onBehalfOf.displayName.trim()}` : null;
  if (author.kind === "agent" && author.onBehalfOf) return author.onBehalfOf.displayName?.trim() ? authorWords(author) : `${author.displayName.trim()} (agent)`;
  return author.displayName.trim();
}

function firstLine(text: string, max: number): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== "")?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

function noteCount(el: { readonly kind: string } | undefined): number {
  if (!el) return 0;
  const body: unknown = el.kind === "question_answer" ? Reflect.get(el, "answer") : el;
  if (typeof body !== "object" || body === null) return 0;
  const legacy: unknown = Reflect.get(body, "privateNote");
  const scoped: unknown = Reflect.get(body, "privateNotes");
  return (typeof legacy === "string" && legacy.trim() ? 1 : 0) + (Array.isArray(scoped) ? scoped.length : 0);
}

const EVENT_WORDS: Readonly<Record<string, string>> = { took_over: "Took over the question", forwarded: "Forwarded the question", kept_closed: "Kept the question closed" };

function commentOf(entry: QuestionThreadEntry, problems: string[]): BcfCommentPlan {
  const date = isBcfDateTime(entry.at) ? entry.at : null;
  if (date === null) problems.push(`${entry.id} has no readable date (${JSON.stringify(entry.at)}); the file gives it the export time.`);
  if (entry.kind === "answer") {
    const a = entry.record.answer;
    const author = displayNameOf(a.author) ?? "Unnamed author";
    const outcome = a.outcome.replace(/_/g, " ");
    return { recordId: entry.id, date, author, text: a.text.trim() ? `Answer (${outcome}): ${a.text.trim()}` : `Answer (${outcome}), no text.` };
  }
  const r = entry.record.reply;
  const author = displayNameOf(r.author) ?? "Unnamed author";
  const said: string[] = [];
  if (r.statusChange) said.push(`Status changed to ${words(STATUS_WORDS, r.statusChange.to).toLowerCase()}.`);
  if (r.event) {
    const to = r.event.to?.label ? ` to ${r.event.to.label}` : "";
    said.push(`${words(EVENT_WORDS, r.event.kind)}${to}.${r.event.reason ? ` ${r.event.reason}` : ""}`);
  }
  if (r.text.trim()) said.push(r.text.trim());
  return { recordId: entry.id, date, author, text: said.join(" ") || "Reply, no text." };
}

const round9 = (v: number): number => {
  const r = Math.round(v * 1e9) / 1e9;
  return Object.is(r, -0) ? 0 : r;
};
const metres = (p: { readonly x: number; readonly y: number; readonly z: number }): Triple => [round9(p.x / 1000), round9(p.y / 1000), round9(p.z / 1000)];
const unit = (p: { readonly x: number; readonly y: number; readonly z: number }): Triple => [round9(p.x), round9(p.y), round9(p.z)];

/**
 * The camera a saved 3D view opens with, as BCF writes it, or why there is
 * none. Orthographic views keep their picture height (`ViewToWorldScale`,
 * metres); perspective views their vertical field of view. The aspect ratio
 * is the width over height of the view's crop box seen from the camera: the
 * model stores no screen size, and BCF 3.0 requires one.
 */
export function bcfCameraOfView(model: Pick<ModelState, "elements">, viewId: string): { readonly camera: BcfCameraPlan } | { readonly problem: string } {
  const view = model.elements[viewId];
  if (view?.kind !== "view" || ("deleted" in view && view.deleted)) return { problem: `${viewId} isn't a view in this model.` };
  if (view.viewType !== "three_d") return { problem: `${view.name} isn't a 3D view, so it has no camera.` };
  const camera = viewCamera3d(model as ModelState, view);
  const box = viewCropBox3d(model as ModelState, view);
  if (!camera || !box) return { problem: `${view.name} has no saved camera.` };
  return bcfCameraOf(camera, box, view.props?.projection === "orthographic" ? "orthographic" : "perspective", view.name);
}

/**
 * A MutinyBIM 3D camera and the box it looks at, as BCF writes the camera, or
 * why it can't be written. `name` says whose camera it is in the problem.
 */
export function bcfCameraOf(camera: View3dCamera, box: CropBox3d, projection: "orthographic" | "perspective", name: string): { readonly camera: BcfCameraPlan } | { readonly problem: string } {
  const numbers = [camera.eye.x, camera.eye.y, camera.eye.z, camera.target.x, camera.target.y, camera.target.z, camera.up.x, camera.up.y, camera.up.z];
  const length = Math.hypot(camera.target.x - camera.eye.x, camera.target.y - camera.eye.y, camera.target.z - camera.eye.z);
  if (numbers.some((n) => !Number.isFinite(n)) || !(length > 0)) return { problem: `${name}'s saved camera has no usable position or direction. Look at the model again and save the view.` };
  const window = cameraWindow(camera, box);
  const width = window.max.x - window.min.x;
  const height = window.max.y - window.min.y;
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width / height)) return { problem: `${name}'s crop box has no width or height seen from its camera, so its picture has no shape.` };
  const frame = cameraFrame(camera);
  const common = { point: metres(camera.eye), direction: unit({ x: -frame.toViewer.x, y: -frame.toViewer.y, z: -frame.toViewer.z }), up: unit(frame.upward), aspectRatio: round9(width / height) };
  if (projection === "orthographic") {
    if (!(camera.orthoHeightMm > 0) || !Number.isFinite(camera.orthoHeightMm)) return { problem: `${name} is orthographic with no picture height. Save the view again.` };
    return { camera: { kind: "orthogonal", ...common, viewToWorldScale: round9(camera.orthoHeightMm / 1000) } };
  }
  if (!(camera.fovDeg > 0 && camera.fovDeg < 180)) return { problem: `${name}'s field of view (${camera.fovDeg}°) isn't between 0° and 180°.` };
  return { camera: { kind: "perspective", ...common, fieldOfView: round9(camera.fovDeg) } };
}

function documentWords(model: Pick<ModelState, "elements">, refs: Question["anchor"]["documentRefs"]): string[] {
  return (refs ?? []).map((ref) => {
    const el = model.elements[ref.id];
    const name = el?.kind === "sheet" ? `sheet ${el.number} ${el.title}` : el?.kind === "view" ? `view ${el.name}` : `${ref.kind} ${ref.id} (not in this model)`;
    return ref.detail ? `detail ${ref.detail} on ${name}` : name;
  });
}

type TopicModel = Pick<ModelState, "elements"> & Partial<Pick<ModelState, "settings">>;

function topicOf(shared: Pick<ModelState, "elements">, original: TopicModel, q: Question): BcfTopicPlan {
  const problems: string[] = [];
  const thread = questionThread(shared.elements, q.id);
  const comments = (thread?.entries ?? []).map((entry) => commentOf(entry, problems));
  if (q.answer?.trim() && !(thread?.entries ?? []).some((e) => e.kind === "answer" && e.record.answer.text.trim() === q.answer?.trim())) {
    comments.push({ recordId: `${q.id}#answer`, date: null, author: "MutinyBIM", text: `${q.status === "assumed" ? "Current assumption" : "Answer recorded on the question"}: ${q.answer.trim()}` });
    problems.push(`The answer stored on ${q.number} has no date; the file gives it the export time.`);
  }
  const elementIds: string[] = [];
  const missingElementIds: string[] = [];
  for (const id of new Set(q.anchor.elementIds)) {
    const el = shared.elements[id];
    if (el && !("deleted" in el && el.deleted)) elementIds.push(id);
    else missingElementIds.push(id);
  }
  let viewpoint: BcfViewpointPlan | null = null;
  let viewpointProblem: string | null = null;
  for (const ref of q.anchor.documentRefs ?? []) {
    const el = shared.elements[ref.id];
    if (ref.kind !== "view" || el?.kind !== "view" || el.viewType !== "three_d") continue;
    const found = bcfCameraOfView(shared, ref.id);
    if ("camera" in found) {
      viewpoint = { viewId: el.id, viewName: el.name, camera: found.camera };
      viewpointProblem = null;
      break;
    }
    viewpointProblem ??= found.problem;
  }
  const documents = documentWords(shared, q.anchor.documentRefs);
  const asker = displayNameOf(q.askedByAuthor);
  const pin = q.anchor.point;
  const level = pin && shared.elements[pin.levelId];
  const units = unitSystemOf(original);
  const location = pin ? `Pin on ${level?.kind === "level" ? level.name : pin.levelId} at model X ${fineLengthText(pin.position.x, units)}, Y ${fineLengthText(pin.position.y, units)}.` : "";
  const description = [
    q.text.trim(),
    location,
    q.publicNote?.trim() ? `Note: ${q.publicNote.trim()}` : "",
    `Asked of: ${q.askOf}.`,
    documents.length > 0 ? `Drawings: ${documents.join("; ")}.` : "",
  ].filter((line) => line !== "").join("\n");
  let privateNotesLeftOut = noteCount(original.elements[q.id]);
  for (const entry of thread?.entries ?? []) privateNotesLeftOut += noteCount(original.elements[entry.id]);
  return {
    questionId: q.id,
    number: q.number,
    title: `${q.number} ${firstLine(q.text, 120)}`.trim(),
    topicType: words(TYPE_WORDS, q.type),
    topicStatus: words(STATUS_WORDS, q.status),
    creationAuthor: asker,
    assignedTo: q.askOf,
    stage: q.closeBy?.trim() ? q.closeBy.trim() : null,
    description,
    comments,
    elementIds,
    missingElementIds,
    documents,
    viewpoint,
    viewpointProblem,
    privateNotesLeftOut,
    problems,
  };
}

const byNumber = (a: Question, b: Question): number => a.number.localeCompare(b.number, "en", { numeric: true }) || a.id.localeCompare(b.id);

/**
 * The BCF topics a set of questions makes, one per question, in the order
 * named (omitted: every question, by number). Throws, in words, on an empty
 * list, a name that matches no question or one that matches two, and more
 * than `MAX_BCF_TOPICS`.
 */
export function bcfTopicPlans(model: TopicModel, options: BcfTopicsOptions = {}): readonly BcfTopicPlan[] {
  const shared = projectModelForAudience(model as ModelState);
  let chosen: Question[];
  if (options.questions === undefined) {
    chosen = questionsIn(shared.elements).sort(byNumber);
  } else {
    if (!Array.isArray(options.questions) || options.questions.length === 0) throw new Error("Name at least one question, or leave questions out to write every question in the model.");
    const all = questionsIn(shared.elements);
    const unknown: string[] = [];
    const seen = new Set<string>();
    chosen = [];
    for (const raw of options.questions) {
      const ref = typeof raw === "string" ? raw.trim() : "";
      const direct = ref ? questionAt(shared.elements, ref) : undefined;
      const byNum = direct ? [direct] : all.filter((q) => q.number.trim().toLowerCase() === ref.toLowerCase());
      if (byNum.length > 1) throw new Error(`${ref} is the number of ${byNum.length} questions (${byNum.map((q) => q.id).join(", ")}). Name one by its id.`);
      const q = byNum[0];
      if (!q) {
        unknown.push(ref ? `"${ref}"` : "a blank name");
        continue;
      }
      if (!seen.has(q.id)) chosen.push(q);
      seen.add(q.id);
    }
    if (unknown.length > 0) throw new Error(`No question in this model is ${unknown.join(", ")}. Use a question's id or number (documents.bcfTopics lists them all when questions is left out).`);
  }
  if (chosen.length > MAX_BCF_TOPICS) throw new Error(`That is ${chosen.length} questions; one BCF file holds at most ${MAX_BCF_TOPICS}. Name the ones to send.`);
  return chosen.map((q) => topicOf(shared, model, q));
}
