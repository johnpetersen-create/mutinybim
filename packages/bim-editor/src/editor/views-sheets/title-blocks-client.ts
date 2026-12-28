'use client'

import type { TitleBlockDefinition, TitleBlockRow } from '@permitzip/bim-kernel'
import type { EditorDataAnswer, EditorDataHost } from '@permitzip/bim-editor-host'
import { EditorServiceUnavailableError } from '@permitzip/bim-editor/host/unavailable'
import { z } from 'zod'
import { readAnswer } from '../../contracts/read-answer'

/** A title block from the firm library, as the sheet dialog and Settings list it. */
export interface TitleBlockChoice {
  readonly id: string
  readonly name: string
  readonly paperName: string
  readonly row: TitleBlockRow
  readonly isDefault: boolean
}

export interface TitleBlockList {
  readonly choices: readonly TitleBlockChoice[]
  readonly defaultId: string | null
  readonly canWrite: boolean
}

const point = z.looseObject({ x: z.number().positive(), y: z.number().positive() })
const margins = z.looseObject({ left: z.number(), right: z.number(), top: z.number(), bottom: z.number() })
const font = z.looseObject({ family: z.string(), weight: z.number() })
/** What the Settings list and its preview read. A sheet that uses the row has it checked in full. */
const definition = z.looseObject({
  paperMm: point,
  marginsMm: margins,
  colors: z.looseObject({ ink: z.string(), label: z.string(), accent: z.string() }),
  fonts: z.looseObject({ display: font, displayBold: font, body: font }),
  lines: z.looseObject({ borderMm: z.number(), dividerMm: z.number(), ruleMm: z.number() }),
  slots: z.array(z.looseObject({ kind: z.string() })),
})
const isDefinition = (v: unknown): v is TitleBlockDefinition => definition.safeParse(v).success

const titleBlockListSchema: z.ZodType<TitleBlockList> = z.looseObject({
  choices: z.array(z.looseObject({
    id: z.string(),
    name: z.string(),
    paperName: z.string(),
    row: z.looseObject({ id: z.string(), revision: z.number(), name: z.string(), definition: z.custom<TitleBlockDefinition>(isDefinition, 'not a title block') }),
    isDefault: z.boolean(),
  })),
  defaultId: z.string().nullable(),
  canWrite: z.boolean(),
})

async function readError(res: EditorDataAnswer): Promise<string> {
  const body: unknown = await res.json().catch((err: unknown) => {
    console.error('[title-blocks-client] error body was not JSON', err)
    return null
  })
  return body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : `HTTP ${res.status}`
}

type TitleBlocksPort = EditorDataHost['titleBlocks']
const TITLE_BLOCKS = 'The title block library'

export async function loadTitleBlocksFrom(port: TitleBlocksPort): Promise<TitleBlockList> {
  if (!port) throw new EditorServiceUnavailableError(TITLE_BLOCKS)
  return readAnswer(port.list(), titleBlockListSchema, 'load the title blocks')
}

export async function makeDefaultTitleBlockFrom(port: TitleBlocksPort, id: string): Promise<void> {
  if (!port) throw new EditorServiceUnavailableError(TITLE_BLOCKS)
  const res = await port.makeDefault({ id })
  if (!res.ok) throw new Error(await readError(res))
}
