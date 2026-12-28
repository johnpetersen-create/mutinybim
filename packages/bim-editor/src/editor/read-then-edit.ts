import type { Command, ModelState } from '@permitzip/bim-kernel'
import type { ModelSession } from './model-session'

type Session = Pick<ModelSession, 'openedCopy' | 'submitAndHear' | 'element'>

export interface ReadThenEdit<Read> {
  /** The session of the page, asked before and after. */
  readonly session: () => Session | null
  /** What takes a moment, such as reading a file. */
  readonly read: () => Promise<Read>
  /** The edit, made from the model as it is by then, or why there is none. */
  readonly edit: (read: Read, element: (id: string) => ModelState['elements'][string] | null) => { readonly command: Command; readonly label: string } | string
}

/**
 * An edit that waits for something first. It is made only in the copy of the model it was asked for in: somebody who has
 * moved to another branch meanwhile, or there and back, or whose model was reset, hears that nothing happened. Answers when the model server has,
 * null when it is saved, else why not in words. The caller shows them, and nobody else does.
 */
export async function readThenEdit<Read>({ session, read, edit }: ReadThenEdit<Read>): Promise<string | null> {
  const before = session()?.openedCopy()
  try {
    const got = await read()
    const now = session()
    if (!now || before === undefined) return "The model isn't open. Try again in a moment."
    if (now.openedCopy() !== before) return 'Another copy of the model was opened, or this one was reloaded, in the meantime. Try again in the copy you want it in.'
    const made = edit(got, (id) => now.element(id))
    return typeof made === 'string' ? made : await now.submitAndHear(made.command, made.label, { tells: true })
  } catch (err) {
    console.error('[read-then-edit]', err)
    return err instanceof Error ? err.message : 'Something went wrong. Try again in a moment.'
  }
}
