'use client'

import type { z } from 'zod'
import type { RecordSetSigningMode, RecordSetSource, SheetRevision } from '@permitzip/bim-kernel'
import type { EditorDataAnswer, EditorDataHost } from '@permitzip/bim-editor-host'
import { EditorServiceUnavailableError } from '@permitzip/bim-editor/host/unavailable'
import { historyInStatusSchema, issuedSetSchema, printedSetSchema, setHistorySchema, setStatusSchema, type IssuedSetAnswer, type PrintedSetAnswer, type SetHistoryAnswer, type SetStatus } from './drawing-set-answers'

/**
 * The browser's side of Print set and Issue set: the Building Model asks the
 * host's server, which prints and issues through the same path as the agent's
 * tools.
 */

export type { SetStatus } from './drawing-set-answers'

async function answer<T>(res: EditorDataAnswer, schema: z.ZodType<T>, doing: string): Promise<T> {
  const body: unknown = await res.json().catch((err: unknown) => {
    console.error(`[drawing-set-client] ${doing}: the answer wasn't readable`, err)
    return null
  })
  if (!res.ok) {
    const said = body && typeof body === 'object' ? ((body as { error?: unknown; detail?: unknown }).detail ?? (body as { error?: unknown }).error) : null
    throw new Error(typeof said === 'string' && said ? said : `${doing} failed (HTTP ${res.status}). Try again.`)
  }
  const read = schema.safeParse(body)
  if (read.success) return read.data
  console.error(`[drawing-set-client] ${doing}: unexpected answer`, read.error.issues.slice(0, 3))
  // The set may already be printed or issued, so don't just say "try again".
  throw new Error(`${doing}: the server's answer couldn't be read. Reload the page and check the set before you try again.`)
}

type DrawingSetsPort = EditorDataHost['drawingSets']

function portOf(port: DrawingSetsPort): NonNullable<DrawingSetsPort> {
  if (!port) throw new EditorServiceUnavailableError('Printing and issuing sets')
  return port
}

export async function fetchIssueHistoryFrom(port: DrawingSetsPort, projectId: string, modelId: string): Promise<SetHistoryAnswer> {
  const host = portOf(port)
  if (!host.history) return (await answer(await host.status({ projectId, modelId }), historyInStatusSchema, 'Checking the set')).history
  return answer(await host.history({ projectId, modelId }), setHistorySchema, 'Reading issued sets')
}

export async function fetchSetStatusFrom(port: DrawingSetsPort, projectId: string, modelId: string, sheets?: readonly string[]): Promise<SetStatus> {
  return answer(await portOf(port).status({ projectId, modelId, ...(sheets ? { sheets } : {}) }), setStatusSchema, 'Checking the set')
}

export async function printSetFrom(port: DrawingSetsPort, projectId: string, modelId: string, input: { sheets?: readonly string[]; title?: string }): Promise<PrintedSetAnswer> {
  const res = await portOf(port).print({ projectId, modelId, input })
  return answer(res, printedSetSchema, 'Printing the set')
}

export async function issueSetFrom(
  port: DrawingSetsPort,
  projectId: string,
  modelId: string,
  input: {
    name: string
    expectedRevision: number
    sheets?: readonly string[]
    addRevision?: SheetRevision
    acceptChangesSincePrint?: boolean
    purpose?: 'standard' | 'decision' | 'record'
    recordSet?: { readonly source: RecordSetSource; readonly signingMode?: RecordSetSigningMode }
  },
): Promise<IssuedSetAnswer> {
  const res = await portOf(port).issue({ projectId, modelId, input })
  return answer(res, issuedSetSchema, 'Issuing the set')
}
