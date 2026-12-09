import { z } from "zod";
import { canonicalize, sha256HexOf } from "../authorship/canonical";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/);
const text = z.string().trim().min(1).max(200);
const digest = z.string().regex(/^[a-f0-9]{64}$/, "Use the lowercase SHA-256 of the exact source bytes.");
const lengthMm = z.number().finite().max(1e8).min(-1e8);
export function isFederationDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
const date = z.string().refine(isFederationDate, "Use a real calendar date (YYYY-MM-DD).");

// Transforms bring local model mm into the agreed federation's *local* mm.
// Projected survey ordinates belong in the site record, not Float32 vertices.
export const federationRegistrationSchema = z.object({
  coordinateSetupId: id,
  translationMm: z.tuple([lengthMm, lengthMm, lengthMm]),
  rotationDeg: z.number().finite().min(-360).max(360),
}).strict();

export const federationSourceSchema = z.object({
  id,
  modelId: text,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  contentSha256: digest,
  discipline: text,
  registration: federationRegistrationSchema,
}).strict();

const memberSchema = z.object({
  /** Stable review identity, not a geometry ID guessed across source revisions. */
  id,
  sourceId: id,
  elementId: text,
  state: z.enum(["linked", "provisional", "reviewed"]),
  reviewRef: text.optional(),
}).strict();

const activitySchema = z.object({
  id,
  title: text,
  memberIds: z.array(id).min(1).max(50_000),
  start: date,
  finish: date,
}).strict();

const observationSchema = z.object({
  memberId: id,
  date,
  state: z.enum(["not-started", "in-progress", "complete"]),
  evidenceRef: text,
}).strict();

export const federationPlanSchema = z.object({
  projectId: id,
  frameId: id,
  milestoneId: id,
  reviewedOn: date,
  sources: z.array(federationSourceSchema).min(1).max(32),
  members: z.array(memberSchema).min(1).max(50_000),
  activities: z.array(activitySchema).max(10_000),
  observations: z.array(observationSchema).max(50_000),
}).strict();

export type FederationPlan = z.infer<typeof federationPlanSchema>;
export type FederationSource = z.infer<typeof federationSourceSchema>;
export type FederationMember = z.infer<typeof memberSchema>;
export type FederationActivity = z.infer<typeof activitySchema>;
export type FederationObservation = z.infer<typeof observationSchema>;

const milestoneSchema = z.object({
  format: z.literal("mutiny-federation-milestone/v1"),
  plan: federationPlanSchema,
  previousSha256: digest.nullable(),
  sha256: digest,
}).strict();
export type FederationMilestone = z.infer<typeof milestoneSchema>;

export class FederationError extends Error {}

function unique<T>(items: readonly T[], keyOf: (item: T) => string, name: string): Map<string, T> {
  const out = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    if (out.has(key)) throw new FederationError(`${name} ${key} is entered twice.`);
    out.set(key, item);
  }
  return out;
}

function validatePlan(plan: FederationPlan): void {
  const sources = unique(plan.sources, (source) => source.id, "Source");
  const members = unique(plan.members, (member) => member.id, "Member");
  unique(plan.members, (member) => canonicalize([member.sourceId, member.elementId]), "Source element");
  for (const member of plan.members) {
    if (!sources.has(member.sourceId)) throw new FederationError(`Member ${member.id} has no pinned source ${member.sourceId}.`);
    if (member.state === "reviewed" && !member.reviewRef) throw new FederationError(`Reviewed member ${member.id} needs a review reference.`);
  }
  unique(plan.activities, (activity) => activity.id, "Activity");
  for (const activity of plan.activities) {
    unique(activity.memberIds, (member) => member, `Member in activity ${activity.id}`);
    if (activity.start > activity.finish) throw new FederationError(`Activity ${activity.id} finishes before it starts.`);
    for (const member of activity.memberIds) {
      if (!members.has(member)) throw new FederationError(`Activity ${activity.id} names missing member ${member}.`);
    }
  }
  unique(plan.observations, (observation) => canonicalize([observation.memberId, observation.date]), "Observation for member and date");
  for (const observation of plan.observations) {
    if (!members.has(observation.memberId)) throw new FederationError(`Observation names missing member ${observation.memberId}.`);
    if (observation.date > plan.reviewedOn) throw new FederationError(`Observation for ${observation.memberId} is later than the milestone's review date.`);
  }
}

export function readFederationMilestone(input: unknown): FederationMilestone {
  const record = milestoneSchema.parse(input);
  const { sha256, ...body } = record;
  if (sha256 !== sha256HexOf(canonicalize(body))) throw new FederationError("Milestone bytes do not match its saved digest.");
  validatePlan(record.plan);
  return record;
}

/** Prepare evidence from explicit selections; it grants no access to the named models. */
export function prepareFederationMilestone(input: unknown, previous?: FederationMilestone): FederationMilestone {
  const plan = federationPlanSchema.parse(input);
  validatePlan(plan);
  const parent = previous && readFederationMilestone(previous);
  if (parent) {
    if (parent.plan.projectId !== plan.projectId || parent.plan.frameId !== plan.frameId) {
      throw new FederationError("A milestone can only follow one from the same project and coordinate frame.");
    }
    if (parent.plan.milestoneId === plan.milestoneId || parent.plan.reviewedOn > plan.reviewedOn) {
      throw new FederationError("Give the next milestone a new ID and a review date on or after the previous one.");
    }
    const earlierMembers = new Map(parent.plan.members.map((member) => [member.id, member]));
    for (const member of plan.members) {
      const old = earlierMembers.get(member.id);
      if (old && (old.sourceId !== member.sourceId || old.elementId !== member.elementId)) {
        throw new FederationError(`Member ${member.id} now names different geometry. Give the replacement its own ID.`);
      }
    }
    const earlier = new Map(parent.plan.sources.map((source) => [source.id, source]));
    const sources = new Map(plan.sources.map((source) => [source.id, source]));
    for (const source of plan.sources) {
      const old = earlier.get(source.id);
      if (!old) continue;
      if (old.modelId !== source.modelId || source.revision < old.revision) throw new FederationError(`Source ${source.id} moves to a different or earlier model. Link it as a new source.`);
      if (source.revision === old.revision && source.contentSha256 !== old.contentSha256) throw new FederationError(`Source ${source.id} has different bytes for the same revision.`);
    }
    for (const member of plan.members) {
      if (member.state !== "reviewed") continue;
      const oldReview = earlierMembers.get(member.id);
      const oldSource = earlier.get(member.sourceId), source = sources.get(member.sourceId);
      if (oldReview?.state !== "reviewed" || oldReview.reviewRef !== member.reviewRef || !oldSource || !source) continue;
      if (oldSource.contentSha256 !== source.contentSha256 || canonicalize(oldSource.registration) !== canonicalize(source.registration)) {
        throw new FederationError(`Review for ${member.id} is from an earlier drawing or placement. Mark it provisional or cite a new review.`);
      }
    }
  }
  const body = { format: "mutiny-federation-milestone/v1" as const, plan, previousSha256: parent?.sha256 ?? null };
  return { ...body, sha256: sha256HexOf(canonicalize(body)) };
}

/** Save/issue only the exact preview the reviewer saw. The host owns authentication and storage. */
export function confirmFederationMilestone(input: unknown, reviewedSha256: string): FederationMilestone {
  const milestone = readFederationMilestone(input);
  if (milestone.sha256 !== reviewedSha256) throw new FederationError("The federation preview changed. Review it again before confirming this milestone.");
  return milestone;
}

export type PlannedProgress = "not-scheduled" | "planned-not-started" | "planned-in-progress" | "planned-complete";
export type ObservedProgress = "not-observed" | FederationObservation["state"];

export interface FederationTimelineRow {
  readonly member: FederationMember;
  readonly planned: PlannedProgress;
  readonly activities: readonly { readonly id: string; readonly state: Exclude<PlannedProgress, "not-scheduled"> }[];
  readonly observed: ObservedProgress;
  readonly evidence: FederationObservation | null;
}

/** A selected date never creates or infers an actual completion. */
export function federationAt(milestone: FederationMilestone, asOf: string): readonly FederationTimelineRow[] {
  date.parse(asOf);
  const plan = readFederationMilestone(milestone).plan;
  const activities = new Map<string, FederationTimelineRow["activities"][number][]>();
  for (const activity of plan.activities) {
    const state = asOf < activity.start ? "planned-not-started" : asOf < activity.finish ? "planned-in-progress" : "planned-complete";
    for (const member of activity.memberIds) {
      const entries = activities.get(member) ?? [];
      entries.push({ id: activity.id, state });
      activities.set(member, entries);
    }
  }
  const observations = new Map<string, FederationObservation>();
  for (const observation of plan.observations) {
    const previous = observations.get(observation.memberId);
    if (observation.date <= asOf && (!previous || previous.date < observation.date)) observations.set(observation.memberId, observation);
  }
  return plan.members.map((member) => {
    const records = activities.get(member.id) ?? [];
    const evidence = observations.get(member.id) ?? null;
    const planned = records.length === 0 ? "not-scheduled"
      : records.every((record) => record.state === "planned-complete") ? "planned-complete"
      : records.some((record) => record.state !== "planned-not-started") ? "planned-in-progress" : "planned-not-started";
    return { member, planned, activities: records, observed: evidence?.state ?? "not-observed", evidence };
  });
}
