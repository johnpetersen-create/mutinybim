// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod'
import { matchesStudy, type StudyIdentity } from '../../contracts/room-study-intent'
import { readAnswer } from '../../contracts/read-answer'

const id = z.string().regex(/\S/)
const index = z.int().nonnegative()
const point = z.tuple([z.number(),z.number()])
const summary = z.looseObject({
  fingerprint: id, revision: index, modelId: id, cells: z.int().positive(),
  spec: z.looseObject({
    caseId: id, spaceId: id, withModelHVAC: z.literal(true),
    withOpenings: z.boolean().optional(), withAirLoops: z.boolean().optional(),
    start: index, intervals: z.int().positive(), substeps: z.int().positive(),
  }),
  turbulence: z.looseObject({ assumptions: id }).optional(),
  humidity: id.optional(),
  solar: z.looseObject({ scope: id }).optional(),
  protocol: z.looseObject({ budget: id, scope: id, engines: z.array(id).min(1) }),
  playback: z.looseObject({ frames: z.int().positive(), release: id }),
  weather: id,
  domainReview: z.looseObject({
    airVolumeM3: z.number().positive(), fluidCells: z.int().positive(), omittedGridPoints: index,
  }).optional(),
  domain: z.looseObject({
    footprintM: z.array(z.tuple([z.number(),z.number()])).min(3).optional(),
    obstructions: z.array(z.looseObject({ elementId: id })).max(128),
  }).optional(),
  timeControl: z.looseObject({
    policy: id, initialBaseSteps: z.int().positive().optional(), maxCo: z.number().positive(), nominalBoundaryCo: z.number().nonnegative().optional(),
    nominalAboveLimit: z.boolean().optional(),
    baseLimit: z.int().positive(), refinedLimit: z.int().positive(),
  }).optional(),
  hvacReview: z.looseObject({
    warnings: z.array(z.string()), outdoorSource: id, scope: id,
    airLoops: z.array(z.looseObject({
      handlerId: id, name: id, vavId: id.optional(),
      ports: z.array(z.looseObject({ id, kind: z.enum(['supply','return']), share: z.number().positive().max(1) })).min(2).max(24),
    })).min(1).max(4).optional(),
    sources: z.array(z.looseObject({
      id, handlerId: id.optional(), vavId: id.optional(), temperatureSource: id.optional(), openingSource: id.optional(),
    })).min(2).max(24),
  }),
  openings: z.array(z.looseObject({
    elementId: id, openingType: z.enum(['window','door']), operation: id.optional(),
    wallM: z.tuple([point,point]).optional(), fromM: point.optional(), toM: point.optional(),
    dischargeCoefficient: z.number().positive().max(1),
    schedule: z.array(z.looseObject({
      fraction: z.number().min(0).max(1), travel: z.number().min(0).max(1).optional(),
      pressurePa: z.number(), temperatureK: z.number().positive(),
      wind: z.looseObject({ speedMps: z.number().nonnegative(), coefficient: z.number() }).optional(),
    })).min(1).max(48),
  })).min(1).max(12).optional(),
  terminals: z.array(z.looseObject({
    id, kind: id, flowM3s: z.number().positive(), temperatureK: z.number().optional(),
  })).min(2).max(24),
  derivedInputs: z.looseObject({ Zone: z.record(z.string(), z.unknown()) }),
})

const receipt = z.looseObject({
  jobId: id, revision: index, fingerprint: id, message: z.string().optional(),
  status: z.enum(['review', 'running', 'qualified', 'published', 'cancelled', 'stale', 'failed']),
  summary: summary.optional(),
})

export type RoomStudyJob = z.infer<typeof receipt>
export type RoomStudySummary = z.infer<typeof summary>
export type StudyAction = 'prepare' | 'approve' | 'status' | 'publish' | 'cancel'

type Command =
  | { action: 'prepare'; plan: unknown }
  | { action: Exclude<StudyAction, 'prepare'>; job: RoomStudyJob; operator?: string }

export async function roomStudyRequest(
  copyId: string,
  target: StudyIdentity,
  cmd: Command,
  signal: AbortSignal,
): Promise<RoomStudyJob> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const { action } = cmd
  if (action === 'approve' || action === 'publish') {
    if (!cmd.operator) throw Error('Enter your operator key to continue.')
    headers['X-Mutiny-Room-Operator'] = cmd.operator
  }
  const body = action === 'prepare' ? { action, plan: cmd.plan }
    : { action, jobId: cmd.job.jobId, ...(action === 'approve' || action === 'publish' ? { fingerprint: cmd.job.fingerprint } : {}) }
  const answer = await readAnswer(fetch('/api/thermal/room-study?' + new URLSearchParams({ model: copyId }), {
    method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store',
    signal, headers, body: JSON.stringify(body),
  }), receipt, 'verify the room study')
  const { summary: review } = answer
  if (answer.revision !== target.revision ||
      (action !== 'prepare' && (answer.jobId !== cmd.job.jobId || answer.fingerprint !== cmd.job.fingerprint)) ||
      (action === 'prepare' && !['review', 'running', 'qualified'].includes(answer.status)) ||
      ((answer.status === 'review' || answer.status === 'qualified') && !review) ||
      (review && (review.modelId !== target.modelId || review.revision !== target.revision ||
        !matchesStudy(target, review.spec) || review.spec.spaceId !== target.spaceId || review.fingerprint !== answer.fingerprint))) {
    throw Error('This reply does not match the room and revision. Refresh the saved model and prepare a new study.')
  }
  if (review && (Boolean(review.turbulence) !== Boolean(review.spec.withTurbulence) ||
      Boolean(review.humidity) !== Boolean(review.spec.withHumidity) ||
      Boolean(review.solar) !== Boolean(review.spec.withSolar))) {
    throw Error('Review the assumptions for all requested physics before running the study.')
  }
  if (review?.spec.withOpenings && review.spec.withAirLoops &&
      (!review.hvacReview.airLoops || !review.openings ||
        review.openings.some(o => o.schedule.length !== review.spec.intervals) ||
        new Set(review.openings.map(o => o.elementId)).size !== review.openings.length)) {
    throw Error('Review every door and window interval with the serving air handlers before approval.')
  }
  if (review?.spec.withOpenings && (review.domain || review.domainReview) &&
      (!review.domain || !review.domainReview || !review.spec.withAirLoops || !review.openings ||
        review.openings.some(({ wallM, fromM, toM }) => {
          if (!wallM || !fromM || !toM || fromM[0] !== 0 || fromM[1] < 0 || toM[1] <= fromM[1]) return true
          const [[x,y],[u,v]] = wallM
          return toM[0] <= 0 || Math.abs(Math.hypot(x-u,y-v)-toM[0]) > 1e-7
        }))) {
    throw Error('Check every opening against the fitted room walls before approval.')
  }
  return answer
}
