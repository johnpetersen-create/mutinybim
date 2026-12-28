import { z } from 'zod'
import type { ReissueCheck } from '@permitzip/bim-sheets'
import type { IssueCheckResult, IssueSetResult, PrintSetResult, SetHistory, SetSheetPage } from '../../contracts/bim/drawing-set-results'

/**
 * What the Print set and Issue set dialogs and the Versions list read from the
 * host's answers. A host sends more (`contracts/bim/drawing-set-results`), and
 * a small one may leave the rest out, so only these fields are asked for.
 */

type With<T, S extends string, K extends PropertyKey> = Pick<Extract<T, { readonly status: S }>, K & keyof Extract<T, { readonly status: S }>>

const refused = z.looseObject({ status: z.literal('refused'), message: z.string() })
const page: z.ZodType<SetSheetPage> = z.looseObject({ number: z.string(), title: z.string(), page: z.number() })

export type PrintedSet = With<PrintSetResult, 'printed', 'status' | 'revision' | 'sheets' | 'downloadUrl' | 'expiresInSeconds' | 'backgroundsMissing' | 'printNotes'> & { readonly titleBlockNote?: string | undefined }
export type PrintedSetAnswer = PrintedSet | { readonly status: 'refused'; readonly message: string }
export const printedSetSchema: z.ZodType<PrintedSetAnswer> = z.discriminatedUnion('status', [refused, z.looseObject({
  status: z.literal('printed'),
  revision: z.number(),
  sheets: z.array(page),
  downloadUrl: z.string(),
  expiresInSeconds: z.number(),
  titleBlockNote: z.string().optional(),
  backgroundsMissing: z.array(z.string()),
  printNotes: z.array(z.string()),
})])

export type IssuedSet = {
  readonly status: 'issued' | 'already_issued'
  readonly sheets: ReadonlyArray<SetSheetPage & { readonly revision: string | null }>
} & With<IssueSetResult, 'issued' | 'already_issued', 'message' | 'issueId' | 'revision' | 'downloadUrl'>
export type IssuedSetAnswer = IssuedSet | { readonly status: 'refused' | 'not_saved' | 'needs_print'; readonly message: string }
export const issuedSetSchema: z.ZodType<IssuedSetAnswer> = z.discriminatedUnion('status', [
  z.looseObject({ status: z.enum(['refused', 'not_saved', 'needs_print']), message: z.string() }),
  z.looseObject({
    status: z.enum(['issued', 'already_issued']),
    message: z.string(),
    issueId: z.string(),
    revision: z.number(),
    downloadUrl: z.string(),
    sheets: z.array(z.looseObject({ number: z.string(), title: z.string(), page: z.number(), revision: z.string().nullable() })),
  }),
])

export interface SetHistoryAnswer {
  readonly lastPrint: (Pick<NonNullable<SetHistory['lastPrint']>, 'modelRevision' | 'printedAt' | 'downloadUrl'> & { readonly printedByName?: string | undefined }) | null
  readonly issues: ReadonlyArray<Pick<SetHistory['issues'][number], 'issueId' | 'name' | 'modelRevision' | 'issuedAt' | 'issuedByName' | 'sheets' | 'downloadUrl'>>
}
export const setHistorySchema: z.ZodType<SetHistoryAnswer> = z.looseObject({
  lastPrint: z.looseObject({ modelRevision: z.number(), printedAt: z.string(), printedByName: z.string().optional(), downloadUrl: z.string() }).nullable(),
  issues: z.array(z.looseObject({
    issueId: z.string(),
    name: z.string(),
    modelRevision: z.number(),
    issuedAt: z.string(),
    issuedByName: z.string().optional(),
    sheets: z.array(z.looseObject({ number: z.string(), title: z.string(), revision: z.string().nullable() })),
    downloadUrl: z.string(),
  })),
})

type ReadyCheck = With<IssueCheckResult, 'ready', 'status' | 'message' | 'revision' | 'nextRevision'> & {
  /** Anything but `matches_print` reads as "differs", so a status this page doesn't know is safe. */
  readonly comparison: { readonly status: string }
  readonly sheets: ReadonlyArray<{ readonly number: string; readonly title: string }>
}
export interface SetStatus {
  readonly check: ReadyCheck | { readonly status: 'refused'; readonly message: string }
  readonly history: SetHistoryAnswer
  /** Round 10 C10: approvals on these sheets checked against an older rule (absent from an older server). */
  readonly codeCheck?: ReissueCheck | undefined
}

const codeCheckSchema: z.ZodType<ReissueCheck> = z.looseObject({
  ok: z.boolean(),
  words: z.string().nullable(),
  notRecorded: z.number(),
  blocked: z.array(z.looseObject({
    sheetId: z.string(),
    sheetNumber: z.string(),
    recordId: z.string(),
    signer: z.string(),
    signerName: z.string(),
    words: z.string(),
    choices: z.array(z.enum(['recheck', 'override', 'new_approval'])),
    findingId: z.string(),
    sourceVersion: z.string(),
  })),
})

export const setStatusSchema: z.ZodType<SetStatus> = z.looseObject({
  check: z.discriminatedUnion('status', [refused, z.looseObject({
    status: z.literal('ready'),
    message: z.string(),
    revision: z.number(),
    nextRevision: z.string(),
    comparison: z.looseObject({ status: z.string() }),
    sheets: z.array(z.looseObject({ number: z.string(), title: z.string() })),
  })]),
  history: setHistorySchema,
  codeCheck: codeCheckSchema.optional(),
})

/** The Versions list reads only the history, from a host that has no history operation. */
export const historyInStatusSchema: z.ZodType<Pick<SetStatus, 'history'>> = z.looseObject({ history: setHistorySchema })
