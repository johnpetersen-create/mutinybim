import { z } from "zod"

/**
 * What the Propose changes dialog and its routes say to each other (round 9
 * I9). Browser-safe: no Node imports. People only: there is no agent tool
 * for this (the round's tool-token plan).
 */

export const agreementViewSchema = z.object({
  version: z.string(),
  title: z.string(),
  body: z.string(),
  sha256: z.string(),
  acceptedAt: z.string().nullable(),
})
export type AgreementView = z.infer<typeof agreementViewSchema>

export const proposeStateSchema = z.object({
  agreement: agreementViewSchema,
  reference: z.object({ id: z.string(), label: z.string(), disciplines: z.array(z.string()), contributor: z.string().nullable() }),
  /** Why the button can't run here, in words; null when it can. */
  blocked: z.string().nullable(),
  defaultName: z.string(),
})
export type ProposeState = z.infer<typeof proposeStateSchema>

// The report issues opaque keys. Only the import service resolves them against the original run.
const sizeGroupId = z.string().min(1).max(512)
const MAX_PIPE_SIZE_GROUPS = 32
const MAX_PIPE_MATERIALS = 100
// Opaque material and product keys are bound to the original report.
const materialGroupId = z.string().min(1).max(2048)
const groupsFromRun = (max: number, id = sizeGroupId) => z.object({
  runId: z.string().uuid(),
  groupIds: z.array(id).min(1).max(max).refine(ids => new Set(ids).size === ids.length),
}).optional()
export const proposeStartBodySchema = z.object({
  agreementVersion: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(70),
  reviewPipeSizesFromRun: groupsFromRun(MAX_PIPE_SIZE_GROUPS),
  /** One product for each pipe material the file names by a word this model doesn't know (`pipeMaterialReview`). */
  choosePipeMaterialsFromRun: groupsFromRun(MAX_PIPE_MATERIALS, materialGroupId),
  /** Make a floor plan for each floor that gets something. Absent (an older page): none. */
  floorPlans: z.boolean().optional(),
})
export type ProposeStartBody = z.infer<typeof proposeStartBodySchema>

export const proposeStartedSchema = z.object({ jobId: z.string(), runId: z.string(), modelId: z.string() })
export type ProposeStarted = z.infer<typeof proposeStartedSchema>

const classLineSchema = z.object({
  classId: z.string().nullable(),
  label: z.string(),
  converted: z.number(),
  linked: z.array(z.object({ reason: z.string(), count: z.number() })),
})

const objectIdentity = { sourceId: z.string(), entity: z.string(), name: z.string().nullable() }
const fieldValueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("length"), value: z.number(), unit: z.literal("mm") }),
  z.object({ kind: z.literal("boolean"), value: z.boolean() }),
  z.object({ kind: z.literal("global-id"), value: z.string().regex(/^[0-3][0-9A-Za-z_$]{21}$/) }),
])
const fieldCheckSchema = z.object({
  label: z.string(),
  sourceField: z.string(),
  outcome: z.enum(["preserved", "changed", "unread", "not-carried"]),
  sourceValue: fieldValueSchema.nullable(),
  branchValue: fieldValueSchema.nullable(),
})
const openingGeometryValueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("length"), value: z.number(), unit: z.literal("mm") }),
  z.object({ kind: z.literal("angle"), value: z.number().min(0).lt(180), unit: z.literal("deg") }),
])
const openingGeometryCheckSchema = fieldCheckSchema.extend({
  sourceValue: openingGeometryValueSchema.nullable(),
  branchValue: openingGeometryValueSchema.nullable(),
})
const objectCheckValueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("length"), value: z.number(), unit: z.literal("mm") }),
  z.object({ kind: z.literal("global-id"), value: z.string().regex(/^[0-3][0-9A-Za-z_$]{21}$/) }),
  z.object({ kind: z.literal("ifc-entity"), value: z.string().regex(/^Ifc[A-Za-z0-9]{1,92}$/) }),
  z.object({ kind: z.literal("storey-name"), value: z.string().min(1).max(120) }),
])
/** Class, storey, system and slab checks (#2339), kept apart so a reader of the older groups never meets the new value kind. */
const objectCheckSchema = fieldCheckSchema.extend({
  field: z.enum(["class", "storey", "system", "slab_bottom", "slab_thickness"]),
  sourceValue: objectCheckValueSchema.nullable(),
  branchValue: objectCheckValueSchema.nullable(),
})
const objectEvidenceRowSchema = z.discriminatedUnion("outcome", [
  z.object({
    ...objectIdentity, outcome: z.literal("converted"), elementId: z.string(), classLabel: z.string(),
    ambiguousSource: z.literal(true).optional(),
    fieldChecks: z.array(fieldCheckSchema).optional(), openingGeometryChecks: z.array(openingGeometryCheckSchema).optional(),
    objectChecks: z.array(objectCheckSchema).optional(),
  }),
  z.object({ ...objectIdentity, outcome: z.literal("linked"), reason: z.string() }),
  z.object({ ...objectIdentity, outcome: z.literal("unreadable"), reason: z.string() }),
])

export const importReportSchema = z.object({
  source: z.object({ id: z.string(), label: z.string(), disciplines: z.array(z.string()) }),
  converted: z.number(),
  stayLinked: z.number(),
  levelsAdded: z.array(z.string()),
  floorPlans: z.array(z.string()).optional(),
  /** The branch and the revision the import starts at there, for one Undo of all of it. */
  firstSave: z.object({ modelId: z.string().min(1), revision: z.number().int().positive() }).optional(),
  classes: z.array(classLineSchema),
  notes: z.array(z.string()),
  summary: z.string(),
  objectEvidence: z.object({
    total: z.number(), rows: z.array(objectEvidenceRowSchema),
    landing: z.object({ modelId: z.string(), revision: z.number().int().nonnegative() }).optional(),
  }).optional(),
  pipeSizeReview: z.object({
    total: z.number().int().nonnegative(),
    groups: z.array(z.object({
      id: sizeGroupId,
      product: z.string().min(1),
      nominalMm: z.number().positive(),
      outsideMm: z.number().positive(),
      minDrawnMm: z.number().positive(),
      maxDrawnMm: z.number().positive(),
      count: z.number().int().positive(),
      planned: z.number().int().nonnegative(),
      reviewed: z.boolean(),
      examples: z.array(z.string()).max(3),
    }).refine(g => g.minDrawnMm <= g.maxDrawnMm && g.maxDrawnMm < g.outsideMm && g.planned <= g.count)).max(MAX_PIPE_SIZE_GROUPS),
  }).refine(r => r.total >= r.groups.length && new Set(r.groups.map(g => g.id)).size === r.groups.length).optional(),
  pipeMaterialReview: z.object({
    materials: z.array(z.object({
      key: z.string().max(255),
      wordings: z.array(z.string().min(1).max(255)).max(10),
      moreWordings: z.number().int().nonnegative(),
      count: z.number().int().positive(),
      examples: z.array(z.string()).max(3),
      products: z.array(z.object({
        id: materialGroupId,
        productId: z.string().min(1).max(200),
        product: z.string().min(1).max(200),
        count: z.number().int().positive(),
        planned: z.number().int().nonnegative(),
        chosen: z.boolean(),
      }).refine(p => p.planned <= p.count)).min(1),
    }).refine(m => m.products.every(p => p.count <= m.count))).max(MAX_PIPE_MATERIALS),
    leftOut: z.object({ total: z.number().int().positive(), names: z.array(z.string()).max(20) }).optional(),
  }).refine(r => new Set(r.materials.map(m => m.key)).size === r.materials.length
    && new Set(r.materials.flatMap(m => m.products.map(p => p.id))).size === r.materials.reduce((n, m) => n + m.products.length, 0)).optional(),
  pipeSlopeReview: z.object({
    total: z.number().int().nonnegative(),
    groups: z.array(z.object({
      sourceGroupId: z.string().regex(/^[0-3][0-9A-Za-z_$]{21}$/),
      name: z.string().max(80),
      bands: z.array(z.object({ maxNominalIn: z.number().positive().max(1000), inPerFt: z.number().min(0).max(2) })).min(1).max(20),
      status: z.enum(["not_reviewed", "planned", "not_planned"]),
    })).max(32),
  }).optional(),
  // Classification codes from the file (#2145): what was stored, and what stays in the linked file and why.
  classification: z.looseObject({
    stored: z.number().int().nonnegative(),
    elements: z.number().int().nonnegative(),
    lists: z.array(z.looseObject({ name: z.string(), system: z.string(), codes: z.number().int().nonnegative() })),
    leftOut: z.number().int().nonnegative(),
    leftOutCodes: z.array(z.looseObject({ sourceId: z.string(), list: z.string().nullable(), code: z.string(), reason: z.string() })).max(20),
  }).optional(),
})
export type ImportReportView = z.infer<typeof importReportSchema>
export type ImportObjectEvidenceView = NonNullable<ImportReportView["objectEvidence"]>

export const placementRepairFieldSchema = z.enum(["wall_base", "slab_top"])
export type PlacementRepairField = z.infer<typeof placementRepairFieldSchema>

export const placementRepairBasisSchema = z.object({
  modelId: z.string().min(1),
  baseRevision: z.number().int().nonnegative(),
  elementId: z.string().min(1),
  field: placementRepairFieldSchema,
  levelId: z.string().min(1),
  levelElevationMm: z.number().finite(),
  elementFingerprint: z.string().min(1),
})

export const placementRepairPreviewSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("proposed"),
    field: placementRepairFieldSchema,
    elementId: z.string().min(1),
    ifcGlobalId: z.string().regex(/^[0-3][0-9A-Za-z_$]{21}$/),
    levelId: z.string().min(1),
    levelName: z.string().min(1),
    currentOffsetMm: z.number().finite(),
    targetOffsetMm: z.number().finite(),
    currentElevationMm: z.number().finite(),
    targetElevationMm: z.number().finite(),
    deltaMm: z.number().finite(),
    maxDeltaMm: z.number().positive(),
    basis: placementRepairBasisSchema,
    summary: z.string().min(1),
  }),
  z.object({
    status: z.literal("not_offered"),
    field: placementRepairFieldSchema,
    elementId: z.string().min(1),
    ifcGlobalId: z.string().nullable(),
    reason: z.string().min(1),
    currentOffsetMm: z.number().finite().optional(),
    targetOffsetMm: z.number().finite().optional(),
    currentElevationMm: z.number().finite().optional(),
    targetElevationMm: z.number().finite().optional(),
    deltaMm: z.number().finite().optional(),
  }),
])
export type PlacementRepairPreviewView = z.infer<typeof placementRepairPreviewSchema>

export const proposeProgressSchema = z.object({
  status: z.enum(["converting", "landing", "done", "failed", "cancelled"]),
  total: z.number(),
  landed: z.number(),
  branchId: z.string().nullable(),
  report: importReportSchema.nullable(),
  error: z.string().nullable(),
})
export type ProposeProgress = z.infer<typeof proposeProgressSchema>

export const PROPOSE_WORDS = {
  button: "Propose changes to this model",
  title: (label: string) => `Propose changes to ${label}`,
  intro: "This opens a copy of this linked model as your own branch. Walls, doors, rooms, slabs, columns, beams, and the runs and parts an add-on can bring in become editable there; everything else keeps showing from the linked model. Main doesn't change.",
  agree: "I accept these terms",
  floorPlans: "Make a floor plan for each floor",
  floorPlansHint: "One for every floor that gets something and has no floor plan yet, showing every trade.",
  start: "Open as my branch",
  preview: "Preview what converts",
  previewAgain: "Preview again",
  previewHint: "See what would become editable, and what would stay linked and why, before you make a branch.",
  previewing: "Reading the linked model. No branch is made.",
  previewNote: "Checked against Main as it is now. No branch was made.",
  previewNothing: "Nothing in this linked model would convert.",
  converting: "Converting the linked model…",
  landing: (landed: number, total: number) => `Adding to your branch: ${landed.toLocaleString()} of ${total.toLocaleString()}`,
  stop: "Stop",
  openBranch: "Open the branch",
  done: "Your branch is ready.",
  stopped: "Stopped.",
  noService: (hostName: string) => `Not available here: ${hostName} doesn't convert linked models yet. The linked model still shows for reference.`,
  notConfigured: "Live editing isn't set up for this project yet, so a linked model can't open as a branch here.",
  notReady: "This linked model's current version isn't ready yet. Wait for it to finish converting.",
  fixture: "The project's test model can't be opened as a branch.",
} as const

/** A short default name for the branch: "Proposal: <model>". */
export function defaultProposalName(label: string): string {
  return `Proposal: ${label}`.slice(0, 70)
}
