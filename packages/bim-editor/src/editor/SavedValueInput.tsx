'use client'

import { useState, type ComponentProps } from 'react'
import { Input } from '../ui/input'

/**
 * A box that saves what was typed, trimmed, when it is left. The text is a draft only while someone types: otherwise the
 * box shows the saved value, so it follows Undo and refusals. Text that ends as it started saves nothing, so it can't
 * undo a change someone else made meanwhile.
 */
export function SavedValueInput({ value, onSave, ...props }: Omit<ComponentProps<typeof Input>, 'value' | 'defaultValue' | 'onChange' | 'onBlur'> & { value: string; onSave: (typed: string) => void }) {
  const [draft, setDraft] = useState<{ text: string; from: string } | null>(null)
  return (
    <Input
      {...props}
      value={draft?.text ?? value}
      onChange={(e) => setDraft({ text: e.target.value, from: draft?.from ?? value })}
      onBlur={() => {
        const typed = draft?.text.trim()
        if (typed !== undefined && typed !== draft?.from) onSave(typed)
        setDraft(null)
      }}
    />
  )
}
