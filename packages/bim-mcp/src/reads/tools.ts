import { layoutBrief } from "../layout-review";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { branchModelId, buildClassIndex, builtinRegistry, storybookIndex, summarizeLinkedModels, type BranchRef, type Discipline, type LinkedSurfaceSource, type ModelState, type Registry } from "@permitzip/bim-kernel";
import { draftQuestionsEmail } from "@permitzip/bim-editor/contracts/bim/questions/draft-email";
import { elementKindRefusal, inspectNetwork, queryElements, summarizeModel, validationIssues } from "@permitzip/bim-sync";
import { evaluateModelSavedOperations, modelHasSavedOperations, savedOperationMessage } from "@permitzip/bim-lint";
import { explain, failure, text } from "../answers";
import { READ_ONLY_TOOL } from "../annotations";
import { validateBranchModelArgs, withBranchRouting } from "../branches";
import type { ReadToolHost, RequirementsBinding } from "../host";
import { BRANCH_ARG, PROJECT_SCHEMAS, area, type CoreSchemas } from "../schemas";
import { readBranchQuestions, SUMMARY_BRANCH_QUESTION_LIMITS } from "../branch-questions";
import { readCoordinationForSession, summaryCoordinationBlock } from "../branch-coordination";
import { notPlacedYet, otherBranchQuestions, questionsList, servedFromLinks, withDesignFacts } from "./design-reads";
import { agentImpactOfRemoving, agentWhy } from "./graph";
import { waitForRequests } from "./asked";

/**
 * The core reads: what is in the model, by kind, area and discipline; one
 * element's connected system; the open validation issues. Every answer
 * carries the revision it read, so an edit can pass base_revision.
 */

/** An element kind's id: a kernel kind (`wall`) or an add-on's namespaced one (`architecture.sweep`); checked against the kinds in force when read. */
const KIND_ID = /^[A-Za-z][\w.-]*$/;

const DISCIPLINES = ["architecture", "structure", "mechanical", "plumbing", "electrical", "fire_protection"] as const satisfies readonly Discipline[];

/** Ids of the class's elements (its subclasses' too) under the registry, or the refusal naming classes close to what was asked. */
export function classMembers(registry: Registry, model: ModelState, classId: string): readonly string[] | string {
  const cls = registry.getClass(classId);
  if (!cls) {
    const tail = (classId.split(".").pop() ?? classId).toLowerCase();
    const stem = tail.slice(0, Math.max(4, tail.length - 2));
    const near = registry
      .listClasses()
      .map((c) => c.id)
      .filter((id) => id.toLowerCase().includes(stem))
      .slice(0, 8);
    return `No class ${classId}.${near.length > 0 ? ` Close: ${near.join(", ")}.` : ""} bim_schedule_fields (mutinybim-schedules) lists every class.`;
  }
  return buildClassIndex(registry, model)
    .elementsOf(cls.id)
    .map((el) => el.id);
}

const MODEL_OWN_REQUIREMENTS: RequirementsBinding = { note: null, withBound: (_model, ask) => ask() };

interface SummaryLinkedModel {
  readonly id: string;
  readonly name: string;
  readonly format: "ifc" | "linked";
  readonly source: "host" | "model_reference";
  readonly revision?: string;
  readonly element_count: number;
  readonly level_count: number;
  readonly wall_count: number;
  readonly opening_count: number;
  readonly space_count: number;
}

function summarizeLinkedModelsForSummary(
  model: ModelState,
  sources: readonly LinkedSurfaceSource[],
): SummaryLinkedModel[] {
  return summarizeLinkedModels(sources, model.elements).map(row => ({
    id: row.id,
    name: row.name,
    format: row.format,
    source: row.source,
    ...(row.revision ? { revision: row.revision } : {}),
    element_count: row.elementCount,
    level_count: row.levelCount,
    wall_count: row.wallCount,
    opening_count: row.openingCount,
    space_count: row.spaceCount,
  }));
}

/** A base revision is local to the parent. A welcome alone cannot identify that parent. */
export function summaryBranches(current: BranchRef | null, listed?: readonly BranchRef[]) {
  const visible = new Set(listed?.map(b => b.modelId));
  const row = (b: BranchRef, known?: BranchRef) => {
    const parent = known?.parentBranchId;
    return {
      id: b.branchId, name: b.name, state: b.state, base_revision: b.baseRevision,
      ...(known && (!parent || visible.has(branchModelId(b.baseModelId, parent))) ? { parent_id: parent ?? null } : {}),
    };
  };
  const own = current ? listed?.find(b => b.modelId === current.modelId && b.baseRevision === current.baseRevision) : undefined;
  return {
    current_branch: current ? row(current, own) : null,
    ...(listed ? { branches: listed.map(b => row(b, b)) } : {}),
  };
}

/** The summary and the element query: the reads every job starts with. */
export function registerBimSummaryReadTools(server: McpServer, rawHost: ReadToolHost, options: { readonly schemas?: CoreSchemas } = {}): void {
  const host = withBranchRouting(rawHost);
  const target = (options.schemas ?? PROJECT_SCHEMAS).reads;
  server.registerTool(
    "bim_model_summary",
    {
      title: "Summarize a MutinyBIM model",
      annotations: READ_ONLY_TOOL,
      description:
        "Start here to choose one area to read. Get the revision, counts by kind, areas, systems, issues and unplaced items (notPlacedYet). " +
        "When available, see serviceLinks, linked_models, decisions, questions and branches. If model_id already names a branch, a different branch argument is refused.",
      inputSchema: {
        ...target,
        ...BRANCH_ARG,
        ...area,
        questions: z.string().trim().min(1).max(60).optional().describe('Use "all" for every status or an audience like "architect" to draft an email about open questions. Nothing is sent.'),
        wait_for_requests: z.boolean().optional().describe("Instead of a summary, wait up to 45 s for what your person asks for in a meeting."),
      },
    },
    async (args, extra) => {
      try {
        const targetArgs = validateBranchModelArgs(args);
        if (args.wait_for_requests) return await waitForRequests(host, extra, targetArgs);
        const ask = args.questions && args.questions.toLowerCase() !== "all" ? args.questions : null;
        return await host.withArea(extra, targetArgs, async (s, level) => {
          const projectName = (ask && host.reads?.projectLabel ? await host.reads.projectLabel(extra, args.project_id) : "") || "this project";
          const model = s.model();
          const questions = questionsList(model, args.questions?.toLowerCase() === "all" ? "all" : undefined);
          let branchBlock: Record<string, unknown> = {};
          if (typeof s.branchesAvailable === "function" && s.branchesAvailable()) {
            const cur = s.branch();
            let elsewhere: ReturnType<typeof otherBranchQuestions> | undefined;
            let branches: readonly BranchRef[] | undefined;
            let coordinationSummary: Record<string, unknown> | undefined;
            try {
              const ans = await s.request({ type: "branch_list" });
              if (ans.type === "branches") {
                branches = ans.branches;
                if (host.withModel) {
                  const asked = await readBranchQuestions({ withModel: host.withModel }, extra, args, s, ans.branches, true, SUMMARY_BRANCH_QUESTION_LIMITS, ask ?? undefined);
                  if (asked?.ok && (asked.read.total > 0 || asked.read.notRead)) elsewhere = otherBranchQuestions(asked.read);
                }
              }
            } catch {
              // Listing branches is advisory on summary; never fail summary if offline/unsupported.
            }
            try {
              const coordState = await readCoordinationForSession(s);
              if (coordState) coordinationSummary = summaryCoordinationBlock(coordState);
            } catch {
              // Advisory: a failed read never fails the summary, but it is not an empty board either.
              coordinationSummary = { unchecked: true };
            }
            branchBlock = {
              ...summaryBranches(cur, branches),
              ...(elsewhere ? { questions_on_other_branches: elsewhere } : {}),
              ...(coordinationSummary ? { coordination: coordinationSummary } : {}),
            };
          }
          const includePrivateNotes = (await host.reads?.includePrivateNotes?.(extra, args.project_id, model.modelId)) === true;
          const sb = storybookIndex(model, { limit: 8, includePublicNotes: true, includePrivateNotes });
          const provenance =
            sb.strictProvenance || sb.activeCount > 0 || sb.supersededCount > 0
              ? {
                  strictProvenance: sb.strictProvenance,
                  activeCount: sb.activeCount,
                  supersededCount: sb.supersededCount,
                  entries: sb.entries.map((e) => ({
                    id: e.id,
                    subjectId: e.subjectId,
                    key: e.key,
                    title: e.title,
                    hasPublicNote: e.hasPublicNote,
                    ...(includePrivateNotes && e.privateNote ? { privateNote: e.privateNote } : {}),
                  })),
                  ...(sb.more > 0 ? { more: sb.more } : {}),
                  hint: sb.strictProvenance
                    ? "Strict provenance is ON: mutating scripts must update the Storybook via ctx.note({ publicNote }) or ctx.decisions.record/supersede. Drill down incrementally with ctx.decisions.storybook({ subjectId }), why(id), or dependsOn(id)."
                    : "Drill down incrementally with ctx.decisions.storybook({ subjectId }), why(id), or dependsOn(id).",
                }
              : undefined;
          const servedFrom = servedFromLinks(model);
          let linkedSources: readonly LinkedSurfaceSource[] = [];
          let linkedNote: string | null = null;
          const loadLinked = host.linkedSurfaces ?? host.reads?.linkedSurfaces;
          if (loadLinked) {
            try {
              const fetched = await loadLinked(extra, args.project_id, model.modelId);
              linkedSources = fetched.sources;
              linkedNote = fetched.note;
            } catch {
              // Listing linked models is advisory on summary; never fail summary if unavailable.
            }
          }
          const linkedModels = summarizeLinkedModelsForSummary(model, linkedSources);
          return text({
            ...summarizeModel(model, level === undefined ? "whole-model" : "visible-slice"),
            ...(servedFrom.count > 0 ? { serviceLinks: servedFrom } : {}),
            ...(linkedNote ? { linked_note: linkedNote } : {}),
            ...(linkedModels.length > 0 ? { linked_models: linkedModels } : {}),
            ...branchBlock,
            client_review: layoutBrief(model, Boolean(args.level || args.zone)),
            review_notes: sb.entries.filter(e => e.publicNote && !e.supersededBy && e.status !== "superseded").slice(0, 6)
              .map(e => ({ id: e.id, key: e.key, status: e.status, note: e.publicNote?.slice(0, 400) })),
            ...(provenance ? { provenance } : {}),
            notPlacedYet: notPlacedYet(model),
            ...(questions.count > 0 || args.questions ? { questions } : {}),
            ...(ask ? { question_email: draftQuestionsEmail(model, { askOf: ask, projectName }) } : {}),
          });
        });
      } catch (err) {
        return explain(err, "bim_model_summary");
      }
    },
  );

  server.registerTool(
    "bim_query_elements",
    {
      title: "Find MutinyBIM elements",
      annotations: READ_ONLY_TOOL,
      description:
        "On large models, pass level and optionally zone. Filter by kind, class or discipline to get elements (inches, feet, CFM), service links and revision. " +
        "The default limit is 50. An unknown kind or class returns an error.",
      inputSchema: {
        ...target,
        ...BRANCH_ARG,
        ...area,
        kinds: z.array(z.string().regex(KIND_ID).max(120)).max(60).optional().describe("Like wall, part or add-on architecture.sweep."),
        class: z.string().min(1).max(120).optional().describe("Use a built-in, add-on or firm ID like mep.receptacle. Matches include subclasses."),
        discipline: z.enum([...DISCIPLINES, "documentation"] as const).optional(),
        ids: z.array(z.string().min(1).max(200)).max(200).optional(),
        limit: z.number().int().min(1).max(500).optional(),
        why: z.boolean().optional().describe("Show requirement IDs for the first 25 elements. Manual citations show only the recorded status."),
        if_removed: z.array(z.string().min(1).max(200)).max(50).optional().describe("Simulate removing up to 50 element IDs to see which code requirements reopen and how quantities change."),
      },
    },
    async (args, extra) => {
      try {
        const targetArgs = validateBranchModelArgs(args);
        return await host.withArea(extra, targetArgs, async (s, level) => {
          const library = args.class ? await (host.reads?.classRegistry?.(extra, args.project_id) ?? Promise.resolve({ registry: builtinRegistry() })) : null;
          const study = args.why || args.if_removed ? await (host.reads?.requirements?.(extra, args.project_id) ?? Promise.resolve(MODEL_OWN_REQUIREMENTS)) : null;
          const model = s.model();
          const unknownKinds = args.kinds ? elementKindRefusal(model, args.kinds) : null;
          if (unknownKinds) return failure(unknownKinds);
          let ids = args.ids;
          if (library && args.class) {
            const members = classMembers(library.registry, model, args.class);
            if (typeof members === "string") return failure(members);
            const of = new Set(members);
            ids = args.ids ? args.ids.filter((id) => of.has(id)) : [...members];
          }
          const found = withDesignFacts(queryElements(model, { kinds: args.kinds, level, zone: args.zone, discipline: args.discipline, ids, limit: args.limit }), model);
          const graph = study
            ? study.withBound(model, () => ({
                ...(args.why ? { why: agentWhy(model, found.rows.slice(0, 25).map((r) => r.id)) } : {}),
                ...(args.if_removed ? { if_removed: agentImpactOfRemoving(model, args.if_removed, `Take out ${args.if_removed.length} element${args.if_removed.length === 1 ? "" : "s"}`) } : {}),
                ...(study.note ? { code_study_note: study.note } : {}),
              }))
            : {};
          return text({ ...found, ...graph, ...(library && "warning" in library && library.warning ? { library_note: library.warning } : {}) });
        });
      } catch (err) {
        return explain(err, "bim_query_elements");
      }
    },
  );
}

/** One element's connected system and the open validation issues. */
export function registerBimNetworkReadTools(server: McpServer, rawHost: ReadToolHost, options: { readonly schemas?: CoreSchemas } = {}): void {
  const host = withBranchRouting(rawHost);
  const target = (options.schemas ?? PROJECT_SCHEMAS).reads;
  server.registerTool(
    "bim_inspect_network",
    {
      title: "Inspect a connected system",
      annotations: READ_ONLY_TOOL,
      description:
        "Before editing a branch, run or terminal, trace one element's connections, airflow and upstream path to equipment. If the element is missing, check the ID and loaded area.",
      inputSchema: { ...target, ...BRANCH_ARG, ...area, element_id: z.string().min(1).max(200) },
    },
    async (args, extra) => {
      try {
        const targetArgs = validateBranchModelArgs(args);
        return await host.withArea(extra, targetArgs, async (s) => {
          const found = inspectNetwork(s.model(), args.element_id);
          return found ? text(found) : failure(`No element ${args.element_id} in this model (or not in the area you loaded).`);
        });
      } catch (err) {
        return explain(err, "bim_inspect_network");
      }
    },
  );

  server.registerTool(
    "bim_validation_issues",
    {
      title: "List MutinyBIM validation issues",
      annotations: READ_ONLY_TOOL,
      description:
        "Check model invariants. Get the revision and up to 50 issues by default, with element IDs. If the level name is ambiguous, retry with its ID. " +
        "For open ends, use checks.openEnds(ctx) or checks.clashes(ctx, { ruleset: 'issue' }).",
      inputSchema: { ...target, ...BRANCH_ARG, ...area, limit: z.number().int().min(1).max(500).optional() },
    },
    async (args, extra) => {
      try {
        const targetArgs = validateBranchModelArgs(args);
        return await host.withArea(extra, targetArgs, async (s, level) => {
          const model = s.model();
          const coverage = level === undefined ? "whole-model" : "visible-slice";
          const limit = Math.max(1, Math.min(args.limit ?? 50, 500));
          const base = validationIssues(model, limit, coverage);
          if (!modelHasSavedOperations(model)) return text(base);
          const opResults = evaluateModelSavedOperations(model, { partial: coverage !== "whole-model" });
          const opIssues = opResults
            .filter((r) => r.status !== "clear")
            .map((r) => {
              const ids = new Set<string>([r.partId]);
              const stepBlockers = r.blockedStepIndex !== null
                ? (r.steps[r.blockedStepIndex]?.blockers ?? r.blockers)
                : r.blockers;
              for (const b of stepBlockers) if (b.elementId) ids.add(b.elementId);
              return {
                code: r.status === "blocked" ? "saved_operation_blocked" : "saved_operation_unchecked",
                message: savedOperationMessage(r),
                elementIds: [...ids],
              };
            });
          if (opIssues.length === 0) return text(base);
          const combined = [...base.issues, ...opIssues];
          return text({
            ...base,
            total: base.total + opIssues.length,
            issues: combined.slice(0, limit),
          });
        });
      } catch (err) {
        return explain(err, "bim_validation_issues");
      }
    },
  );
}
