import { useState } from 'react'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { Input } from '../ui/input'
import { available, conflictingKey, labels, parseShortcutFile, previewXml, saveAliases, serializeShortcuts, useShortcutSettings, type Action, type Aliases } from './drawing-shortcuts'

function fieldsFor(aliases: Aliases | null) {
  if (!aliases) return null
  return Object.fromEntries(Object.entries(aliases).map(([key, action]) => [action, key]))
}

function exportShortcuts(aliases: Aliases) {
  const blob = new Blob([serializeShortcuts(aliases)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'mutinybim-shortcuts.json'
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function ShortcutDialog({ userId, close }: { userId: string; close: () => void }) {
  const current = useShortcutSettings(userId)
  const [options, setOptions] = useState<Aliases>({})
  const [baseline, setBaseline] = useState(() => current.raw)
  const [fields, setFields] = useState(() => fieldsFor(current.stored))
  const stale = baseline !== current.raw
  const selected: Aliases = {}
  let conflict = ''
  for (const [action, key] of Object.entries(fields ?? {})) {
    if (!key) continue
    const other = conflictingKey(key, selected)
    const owner = other && selected[other]
    if (!available(key)) conflict = `${key} is reserved or invalid. Choose one or two letters.`
    else if (other && owner) {
      conflict = `${labels[action as Action]} (${key}) overlaps ${labels[owner]} (${other}). Change or clear one of them.`
    }
    selected[key] = action as Action
  }
  const waitsForText = Object.keys(selected).some(key => key.startsWith('T'))
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  async function read(file: File) {
    setBusy(true)
    try {
      if (file.size > 2_000_000) throw new Error('Choose a file under 2 MB.')
      const bytes = new Uint8Array(await file.arrayBuffer())
      const encoding = bytes[0] === 255 ? 'utf-16le' : bytes[0] === 254 ? 'utf-16be' : 'utf-8'
      const text = new TextDecoder(encoding).decode(bytes)
      if (text.trimStart().startsWith('{')) {
        const imported = parseShortcutFile(text)
        setOptions({})
        setFields(fieldsFor(imported))
        setMessage('Review the imported shortcuts. Save to replace your current set, or cancel to keep it.')
        return
      }
      const { matches, skipped } = previewXml(text)
      setOptions(matches)
      setMessage(`${Object.keys(matches).length} suggestions. Skipped ${skipped} unsupported, duplicate or reserved shortcuts.`)
    } catch (error) {
      setOptions({})
      setMessage(error instanceof Error ? error.message : 'Could not read the file.')
    } finally {
      setBusy(false)
    }
  }
  function save() {
    try {
      if (!fields) return
      if (!saveAliases(userId, selected, baseline)) {
        setMessage('Shortcuts changed in another tab. Reopen this dialog to see the latest settings.')
        return
      }
      close()
    } catch {
      setMessage('Allow site storage to save shortcuts.')
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] flex-col gap-3 overflow-y-auto p-4 sm:gap-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>Drawing shortcuts</DialogTitle>
          <DialogDescription>Choose one or two letters per tool. Clear a field to remove a shortcut. These settings apply only to your account in this browser.</DialogDescription>
        </DialogHeader>
        {!fields && <p role="alert" className="text-sm text-destructive">
          Saved shortcuts could not be read. Choose Reset all to start over or cancel to leave them untouched.
        </p>}
        <div className="max-h-[40vh] min-h-28 space-y-2 overflow-y-auto pr-2">
          {(Object.keys(labels) as Action[]).map(action => (
            <div key={action} className="space-y-1">
              <label className="flex items-center justify-between gap-2 text-sm">
                {labels[action]}
                <Input className="w-20" aria-label={labels[action]} autoComplete="off" maxLength={2}
                  disabled={!fields} value={fields?.[action] ?? ''} onChange={e => setFields({ ...fields, [action]: e.target.value.toUpperCase() })} />
              </label>
              <div className="flex flex-wrap justify-end gap-1 empty:hidden">
                {Object.entries(options).filter(([, target]) => target === action).map(([key]) => (
                  <Button key={key} variant="outline" onClick={() => setFields({ ...fields, [action]: key })}>Use {key}</Button>
                ))}
              </div>
            </div>
          ))}
        </div>
        {conflict && <p role="alert" className="text-sm text-destructive">{conflict}</p>}
        {waitsForText && <p className="text-sm">T waits for a second letter before starting Text. Press Esc to cancel.</p>}
        <p className="text-sm">Import a MutinyBIM JSON file to review a saved set, or choose individual suggestions from a Revit XML file.</p>
        <Input aria-label="Import shortcuts" type="file" accept=".xml,.json" disabled={busy || !fields} onChange={e => {
          const file = e.target.files?.[0]
          if (file) void read(file)
          e.target.value = ''
        }} />
        <p role="status" className="text-sm text-muted-foreground">{busy ? 'Reading shortcuts…' : message}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={busy || !fields || !!conflict} onClick={() => exportShortcuts(selected)}>Export shortcuts</Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => {
            setFields({})
            setOptions({})
            setMessage('Save to remove all personal shortcuts. Built-in shortcuts stay active.')
          }}>Reset all</Button>
        </div>
        {stale && <div role="alert" className="text-sm">
          Shortcuts changed in another tab. Reload to discard your edits and see the latest settings.
          <Button disabled={busy} variant="outline" size="sm" onClick={() => {
            setOptions({})
            setFields(fieldsFor(current.stored))
            setBaseline(current.raw)
            setMessage('')
          }}>Reload shortcuts</Button>
        </div>}
        <DialogFooter>
          <Button variant="outline" onClick={close}>Cancel</Button>
          <Button disabled={busy || !fields || stale || !!conflict} onClick={save}>Save shortcuts</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
