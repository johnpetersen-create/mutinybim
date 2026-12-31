'use client'

import { useState } from 'react'
import { z } from 'zod'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { titleBlockRowSchema, type TitleBlockRow } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { TitleBlockSvgPreview } from './TitleBlockGraphicDialog'

type Port = NonNullable<EditorDataHost['organizationLibrary']>
type Props = { port: Port; current: TitleBlockRow | null; onUse: (row: TitleBlockRow) => void }
const group = z.object({ id: z.string(), name: z.string() })
const revision = group.extend({ label: z.string(), revision: z.number(), kind: z.enum(['title_block', 'part_type']) })
const item = z.object({ type: revision.shape.kind, body: z.record(z.string(), z.unknown()) })
const catalog = z.object({ canAdd: z.boolean().optional(), canPublish: z.boolean(), entries: revision.array() })
const reading = z.object({ item, sheetId: z.string() })
const proposal = z.object({ preview: z.string(), changes: revision.extend({ base: z.number(), item }).array() })
type Group = z.infer<typeof group>
type Revision = z.infer<typeof revision>
type Item = z.infer<typeof item>

async function request(port: Port, input: object) {
  const response = await port(input)
  const body = await response.json()
  if (!response.ok) throw new Error(z.object({ error: z.string() }).parse(body).error)
  return body
}

function sheetRow({ sheetId, item }: z.infer<typeof reading>) {
  return titleBlockRowSchema.parse({ ...group.extend({ revision: z.number(), definition: z.unknown() }).parse(item.body), id: sheetId })
}

// Preview with sample data only. The kernel chooses and draws the actual layout.
function Sample({ value }: { value: Item }) {
  const [discipline, setDiscipline] = useState('')
  const [full, setFull] = useState(false)
  if (value.type === 'part_type') return <details>
    <summary>Part definition</summary>
    <pre className="max-h-48 overflow-auto text-xs">{JSON.stringify(value.body, null, 2)}</pre>
  </details>
  const { definition } = sheetRow({ item: value, sheetId: 'preview' })
  const { projectFields, slots } = z.object({
    projectFields: z.array(z.object({ key: z.string() })).default([]),
    slots: z.array(z.object({ variants: z.array(z.object({ discipline: z.string() })).default([]) })),
  }).parse(definition)
  const fields = Object.fromEntries(projectFields.map(({ key }) => [key, 'SAMPLE']))
  const disciplines = new Set(slots.flatMap(slot => slot.variants.map(v => v.discipline)))
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      {disciplines.size > 0 && <Select value={discipline || '-'} onValueChange={id => setDiscipline(id === '-' ? '' : id)}>
        <SelectTrigger aria-label="Preview discipline"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="-">General</SelectItem>
          {[...disciplines].map(id => <SelectItem key={id} value={id}>{id}</SelectItem>)}
        </SelectContent>
      </Select>}
      <Button type="button" variant="outline" size="sm" onClick={() => setFull(!full)}>{full ? 'Show title strip' : 'Show full sheet'}</Button>
      <span className="text-xs text-muted-foreground">Sample values</span>
    </div>
    <div className="max-h-80 overflow-auto rounded-md border bg-muted p-2 [--mutiny-text:var(--mutiny-paper-text)]">
      <TitleBlockSvgPreview definition={definition} stripOnly={!full} showDrawingArea={false}
        className={full ? 'w-full' : definition.orientation === 'bottom' ? 'min-w-[60rem]' : 'mx-auto w-56'}
        sample={{ fields, ...(discipline ? { discipline } : { sheetNumber: '001' }) }} />
    </div>
  </div>
}

function download(team: Group, value: Item) {
  const bundle = { format: 'mutinybim-library', version: 1, id: 'library.export', revision: 1,
    name: 'Library export', publisher: team.name.slice(0, 120),
    [value.type === 'title_block' ? 'titleBlocks' : 'partTypes']: [value.body] }
  const anchor = document.createElement('a')
  anchor.href = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }))
  anchor.download = 'revision-' + String(value.body.revision) + '.mutinylib.json'
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(anchor.href), 1000)
}

export function OrganizationLibrary({ port, current, onUse }: Props) {
  const [groups, setGroups] = useState<Group[]>()
  const [selected, setSelected] = useState<Group>()
  const [list, setList] = useState<z.infer<typeof catalog>>()
  const [choice, setChoice] = useState<z.infer<typeof reading>>()
  const [plan, setPlan] = useState<(z.infer<typeof proposal> & { bundle: unknown })>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const team = selected?.id

  function clear() {
    setChoice(undefined)
    setPlan(undefined)
    setMessage('')
  }
  async function run(work: () => Promise<void>) {
    setBusy(true)
    clear()
    try { await work() }
    catch (error) {
      setList(undefined)
      setMessage(error instanceof Error && error.constructor === Error ? error.message : 'Could not open the library. Check your file or connection and try again.')
    } finally { setBusy(false) }
  }
  function close() {
    clear()
    setSelected(undefined)
    setGroups(undefined)
    setList(undefined)
  }
  async function browse(id: string) {
    setSelected(groups?.find(g => g.id === id))
    setList(undefined)
    setList(catalog.parse(await request(port, { action: 'catalog', team: id })))
  }
  async function read(entry: Pick<Revision, 'id' | 'revision'>) {
    return reading.parse(await request(port, { action: 'read', team, id: entry.id, revision: entry.revision }))
  }
  async function preview(file: File) {
    if (file.size > 2000000) throw new Error('Choose a library file smaller than 2 MB.')
    const bundle: unknown = JSON.parse(await file.text())
    setPlan({ bundle, ...proposal.parse(await request(port, { action: 'preview', team, bundle })) })
  }
  async function publish() {
    if (!plan || !team) return
    const { saved } = z.object({ saved: z.number() }).parse(await request(port, {
      action: 'publish', team, bundle: plan.bundle, preview: plan.preview,
    }))
    await browse(team)
    setMessage('Published ' + saved + (saved === 1 ? ' revision.' : ' revisions.') + ' Existing sheets are unchanged.')
  }
  return <section className="flex min-w-0 flex-col gap-3 rounded-lg border p-3 text-sm" aria-label="Organization library">
    <Button type="button" variant="outline" disabled={busy} onClick={() => groups ? close() : void run(async () => {
      setGroups(z.object({ groups: group.array() }).parse(await request(port, { action: 'organizations' })).groups)
    })}>{groups ? 'Close organization library' : 'Organization library'}</Button>
    {groups?.length === 0 && <p>Join or create an organization to use a private library.</p>}
    {groups && groups.length > 0 && <Select value={team ?? ''} disabled={busy} onValueChange={id => void run(() => browse(id))}>
      <SelectTrigger aria-label="Organization"><SelectValue placeholder="Choose an organization" /></SelectTrigger>
      <SelectContent>{groups.map(g => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}</SelectContent>
    </Select>}
    <div role="status" className="empty:hidden">{busy ? 'Working…' : message}</div>
    {!list && team && !busy && <Button type="button" variant="outline" onClick={() => void run(() => browse(team))}>Reload library</Button>}
    {list && selected && <>
      {list.canAdd && !list.canPublish && !plan && <p>Choose new items with unused IDs. Ask an owner or admin to update existing items.</p>}
      {(list.canAdd || list.canPublish) && !plan && <Label className="flex flex-col items-start gap-2">Preview a .mutinylib.json file
        <Input type="file" accept=".json" disabled={busy} onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void run(() => preview(file))
        }} />
      </Label>}
      {plan ? <>
        <p>Review changes to <strong>{selected.name}</strong>. Members can read and download all revisions.</p>
        {plan.changes.map(change => <div key={change.id} className="space-y-2 border-t pt-2 break-words">
          <strong>{change.name} · {change.label}</strong>
          <p className="text-xs">{change.id} · {change.base ? 'Revision ' + change.base + ' → ' + change.revision : 'New · Revision ' + change.revision}</p>
          <Sample value={change.item} />
        </div>)}
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => void run(publish)}>Publish to {selected.name}</Button>
          <Button type="button" variant="outline" onClick={clear}>Discard preview</Button>
        </div>
      </> : <>
        <div className="max-h-44 space-y-1 overflow-auto">
          {!list.entries.length && <p>This library is empty.</p>}
          {list.entries.map(entry => <Button type="button" variant="outline" disabled={busy} key={entry.id + '/' + entry.revision}
            className="h-auto w-full justify-start whitespace-normal text-left" onClick={() => void run(async () => setChoice(await read(entry)))}>
            <span className="min-w-0 break-words">{entry.name} · {entry.label} · Revision {entry.revision}
              <span className="block text-xs text-muted-foreground">{entry.id}</span>
            </span>
          </Button>)}
        </div>
        {choice && <>
          <strong>{String(choice.item.body.name)} · Revision {String(choice.item.body.revision)}</strong>
          <Sample value={choice.item} />
          {choice.item.type === 'title_block' && <>
            {current?.id === choice.sheetId && <p>Selected on this sheet · Revision {current.revision}</p>}
            <p>Saving copies this layout into the model. Anyone with model access can see the copy.</p>
            <Button type="button" onClick={() => void run(async () => {
              const entry = group.extend({ revision: z.number() }).parse(choice.item.body)
              onUse(sheetRow(await read(entry)))
              close()
            })}>Use revision {String(choice.item.body.revision)}</Button>
          </>}
          <Button type="button" variant="outline" onClick={() => void run(async () => {
            const entry = group.extend({ revision: z.number() }).parse(choice.item.body)
            download(selected, (await read(entry)).item)
          })}>Download revision</Button>
        </>}
      </>}
    </>}
  </section>
}
