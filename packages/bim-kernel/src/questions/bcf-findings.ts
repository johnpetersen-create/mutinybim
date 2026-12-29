// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { fineLengthText, unitSystemOf } from "../display-units";
import { uuidV5 } from "../ifc-ids";
import type { ModelState } from "../types";
import { boxFromAabb, cameraLookingFrom, elementsAabb, type CropBox3d } from "../view3d";
import { MAX_BCF_TOPICS, bcfCameraOf, type BcfCameraPlan } from "./bcf-topics";

/**
 * What a BCF 3.0 topic says about one check finding (a clash, a clearance,
 * any coordination finding), before any file is written. The second half of
 * the `bcf` export target: questions are planned by `bcfTopicPlans`, findings
 * here. The writer (`bim-ifc`) adds the IFC GlobalIds, the GUIDs and the ZIP.
 *
 * A finding is given, not read from the model: the script runs the check and
 * passes the findings it wants sent. Only the fields named here are read, so a
 * finding from a newer check still plans. The model gives the elements' place:
 *
 * - the viewpoint looks from the south-east, orthographic, at a 3 m box around
 *   the clash point when the finding has one, else at the box around its
 *   elements (the same camera `create_3d_view` with `fit` and `lookFrom`
 *   gives). Nothing is captured from a screen. A finding with neither gets no
 *   viewpoint, and the topic says why;
 * - an element the model no longer has is listed on its topic, never dropped;
 * - linked-model elements keep the GlobalIds their own IFC file gave them.
 */

/** One linked-model element a finding names (read only). */
export interface BcfFindingLinked {
  readonly modelId: string;
  readonly globalId: string;
  readonly name: string;
  readonly ifcClass: string;
}

/** A check finding as the `bcf` export takes it: what `checks.clashes` gives, in model millimetres. */
export interface BcfFindingInput {
  /** The finding's stable id: the topic GUID is made from it, so the same finding sent again updates the same topic. */
  readonly id: string;
  readonly rule: string;
  /** "error", "warning" or "info" (an open value: a newer check's own severity is written as given). */
  readonly severity: string;
  readonly message: string;
  /** Native elements, by id. */
  readonly elementIds: readonly string[];
  readonly linked?: readonly BcfFindingLinked[];
  /** The level the finding is on, by name. */
  readonly level?: string;
  /** Where the clash is, model millimetres; absent when the check gave no point. */
  readonly point?: { readonly x: number; readonly y: number; readonly z: number };
  /** The check's fix hint, in words. */
  readonly fixHint?: string;
}

const MAX_TEXT = 2000;
const MAX_ELEMENTS = 200;
const finite = z.number().finite();

/** The findings of a `bcf` export request as they come back from a stored request. Unknown fields are kept and ignored. */
export const bcfFindingInputSchema: z.ZodType<BcfFindingInput> = z.looseObject({
  id: z.string().trim().min(1).max(8000),
  rule: z.string().trim().min(1).max(200),
  severity: z.string().trim().min(1).max(40),
  message: z.string().max(MAX_TEXT),
  elementIds: z.array(z.string().min(1).max(200)).max(MAX_ELEMENTS),
  linked: z.array(z.looseObject({ modelId: z.string().max(200), globalId: z.string().max(64), name: z.string().max(400), ifcClass: z.string().max(200) })).max(MAX_ELEMENTS).optional(),
  level: z.string().max(200).optional(),
  point: z.looseObject({ x: finite, y: finite, z: finite }).optional(),
  fixHint: z.string().max(MAX_TEXT).optional(),
});

const duplicateFinding = (id: string) => `Finding ${id} is listed twice. Send each finding once.`;

export const bcfFindingInputsSchema = z.array(bcfFindingInputSchema).min(1).max(MAX_BCF_TOPICS).superRefine((findings, ctx) => {
  const ids = new Set<string>();
  for (const [index, finding] of findings.entries()) {
    if (ids.has(finding.id)) {
      ctx.addIssue({ code: "custom", path: [index, "id"], message: duplicateFinding(finding.id) });
      return;
    }
    ids.add(finding.id);
  }
});

/** The topic GUID the `bcf` export gives a finding in a project namespace. */
export const bcfFindingTopicGuidIn = (namespace: string, findingId: string): string => uuidV5(namespace, `bcf-finding:${findingId}`);

/** How big the box around a clash point is (each side, mm). */
export const BCF_FINDING_BOX_MM = 3000;

export interface BcfFindingViewpointPlan {
  /** "clash point": a box around the finding's point; "elements": the box around its elements. */
  readonly aimedAt: "clash point" | "elements";
  readonly camera: BcfCameraPlan;
}

export interface BcfFindingTopicPlan {
  readonly findingId: string;
  readonly rule: string;
  readonly title: string;
  /** BCF TopicType: "Clash" for a clash rule, "Clearance" for a clearance rule, else "Issue". */
  readonly topicType: string;
  /** BCF TopicStatus. A finding the check still reports is open. */
  readonly topicStatus: "Open";
  /** BCF Priority: the finding's severity in words ("Error", "Warning", "Info"). */
  readonly priority: string;
  readonly labels: readonly string[];
  readonly description: string;
  /** Native elements the model still has, in the finding's order. */
  readonly elementIds: readonly string[];
  /** Native element ids the model doesn't have. Listed on the topic, never dropped. */
  readonly missingElementIds: readonly string[];
  readonly linked: readonly BcfFindingLinked[];
  readonly viewpoint: BcfFindingViewpointPlan | null;
  /** Why there is no viewpoint; null when there is one. */
  readonly viewpointProblem: string | null;
}

const SEVERITY_WORDS: Readonly<Record<string, string>> = { error: "Error", warning: "Warning", info: "Info" };

function topicTypeOf(rule: string): string {
  const r = rule.toLowerCase();
  if (r.startsWith("clash") || r.includes(".clash") || r.includes("clash-")) return "Clash";
  if (r.includes("clearance")) return "Clearance";
  return "Issue";
}

function firstLine(text: string, max: number): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== "")?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

type FindingModel = Pick<ModelState, "elements"> & Partial<Pick<ModelState, "settings">>;

function viewpointOf(model: FindingModel, f: BcfFindingInput, elementIds: readonly string[]): { readonly viewpoint: BcfFindingViewpointPlan } | { readonly problem: string } {
  let box: CropBox3d | null = null;
  let aimedAt: BcfFindingViewpointPlan["aimedAt"] = "clash point";
  if (f.point) {
    const h = BCF_FINDING_BOX_MM / 2;
    box = { center: { x: f.point.x, y: f.point.y, z: f.point.z }, halfSize: { x: h, y: h, z: h }, rotationDeg: 0 };
  } else if (elementIds.length > 0) {
    const bounds = elementsAabb(model as ModelState, elementIds);
    if (bounds) {
      box = boxFromAabb(bounds);
      aimedAt = "elements";
    }
  }
  if (!box) return { problem: elementIds.length > 0 ? "The check gave no clash point and its elements have no extent to look at." : "The check gave no clash point and names no element in this model." };
  const camera = cameraLookingFrom(box, "south_east");
  const found = bcfCameraOf(camera, box, "orthographic", `The camera for ${f.id}`);
  return "camera" in found ? { viewpoint: { aimedAt, camera: found.camera } } : found;
}

function topicOf(model: FindingModel, f: BcfFindingInput): BcfFindingTopicPlan {
  const elementIds: string[] = [];
  const missingElementIds: string[] = [];
  for (const id of new Set(f.elementIds)) {
    const el = model.elements[id];
    if (el && !("deleted" in el && el.deleted)) elementIds.push(id);
    else missingElementIds.push(id);
  }
  const linked = [...(f.linked ?? [])];
  const found = viewpointOf(model, f, elementIds);
  const viewpoint = "viewpoint" in found ? found.viewpoint : null;
  const severity = f.severity.trim().toLowerCase();
  const priority = SEVERITY_WORDS[severity] ?? f.severity.trim();
  const units = unitSystemOf(model);
  const at = f.point ? `At model X ${fineLengthText(f.point.x, units)}, Y ${fineLengthText(f.point.y, units)}, Z ${fineLengthText(f.point.z, units)}${f.level?.trim() ? ` on ${f.level.trim()}` : ""}.` : f.level?.trim() ? `On ${f.level.trim()}.` : "";
  const description = [
    f.message.trim(),
    `Check rule ${f.rule} (${severity || "no severity"}).`,
    at,
    f.fixHint?.trim() ? `Fix: ${f.fixHint.trim()}` : "",
    linked.length > 0 ? `Linked model elements: ${linked.map((l) => `${l.name || l.ifcClass} (${l.ifcClass}, ${l.globalId}) in ${l.modelId}`).join("; ")}.` : "",
    viewpoint ? `The viewpoint looks from the south-east, orthographic, at ${viewpoint.aimedAt === "clash point" ? `a ${BCF_FINDING_BOX_MM / 1000} m box around the clash point` : "the box around its elements"}.` : "",
    `Finding ${f.id}: sending it again updates this topic.`,
  ].filter((line) => line !== "").join("\n");
  return {
    findingId: f.id,
    rule: f.rule,
    title: firstLine(f.message, 120) || `${f.rule} finding`,
    topicType: topicTypeOf(f.rule),
    topicStatus: "Open",
    priority,
    labels: [f.rule],
    description,
    elementIds,
    missingElementIds,
    linked,
    viewpoint,
    viewpointProblem: "problem" in found ? found.problem : null,
  };
}

/**
 * The BCF topics a list of findings makes, one per finding, in the order
 * given. Throws, in words, on an empty list, more than `MAX_BCF_TOPICS`, a
 * finding that isn't one, and two findings with the same id.
 */
export function bcfFindingTopicPlans(model: FindingModel, findings: readonly unknown[]): readonly BcfFindingTopicPlan[] {
  if (!Array.isArray(findings) || findings.length === 0) throw new Error("Give at least one finding (checks.clashes lists them).");
  if (findings.length > MAX_BCF_TOPICS) throw new Error(`That is ${findings.length} findings; one BCF file holds at most ${MAX_BCF_TOPICS}. Send the worst first (checks.clashes lists them worst first) or filter by rule or level.`);
  const seen = new Set<string>();
  const out: BcfFindingTopicPlan[] = [];
  findings.forEach((raw, i) => {
    const parsed = bcfFindingInputSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`Finding ${i + 1} isn't a check finding (${issue ? `${issue.path.join(".") || "it"}: ${issue.message}` : "unreadable"}). Pass findings from checks.clashes.`);
    }
    const f = parsed.data;
    if (seen.has(f.id)) throw new Error(duplicateFinding(f.id));
    seen.add(f.id);
    out.push(topicOf(model, f));
  });
  return out;
}
