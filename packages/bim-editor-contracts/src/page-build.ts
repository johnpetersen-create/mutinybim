import { z } from "zod"

/** What a host answers when asked which build of the page it serves now. */
export interface PageBuildAnswer {
  /** Opaque: the editor only compares it with the build it is running. */
  readonly build: string
}

export const pageBuildSchema: z.ZodType<PageBuildAnswer> = z.looseObject({ build: z.string().min(1).max(200) })
