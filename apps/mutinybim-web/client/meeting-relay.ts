import { z } from 'zod'
import { readAnswer } from '@permitzip/bim-editor/contracts/read-answer'

export const relayAnswer = z.looseObject({
  iceServers: z.array(z.looseObject({
    urls: z.union([z.string(), z.array(z.string())]),
    username: z.string().optional(),
    credential: z.string().optional(),
  })),
  expiresAt: z.number(),
})

/** Short-lived relay access for a meeting on this model, asked for only when someone joins one. */
export const meetingRelay = (modelId: string) => (signal: AbortSignal) => readAnswer(
  fetch(`/api/models/${encodeURIComponent(modelId)}/meeting/ice`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal }),
  relayAnswer, 'set up voice',
)
