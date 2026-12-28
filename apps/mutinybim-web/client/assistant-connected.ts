import { z } from 'zod'
import { readAnswer } from '@permitzip/bim-editor/contracts/read-answer'

const connectedAnswer = z.looseObject({ connected: z.boolean() })

/** Whether the signed-in person has an assistant connected, so a meeting can offer to connect one. */
export const assistantConnected = async (signal: AbortSignal): Promise<boolean> =>
  (await readAnswer(fetch('/api/hosted/assistants', { credentials: 'same-origin', cache: 'no-store', signal }), connectedAnswer, 'look up your assistants')).connected
