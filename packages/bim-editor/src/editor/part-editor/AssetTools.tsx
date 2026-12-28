'use client'

import { useMemo, useRef, useState } from 'react'
import { FileBox, Upload } from 'lucide-react'
import { DETAIL_LEVELS, IMPORTED_BODY_FORMATS, featureSchema2, importedBody, isSolidProgramModel,
  type Dim, type ImportedBodyRef, type PartFeature2, type PartModel2, type PartModel3, type PartTypeDefinition,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { DimField } from './DimField'
import { freshId } from './draft'
import { Levels } from './AssetLevels'
import { SymbolTools } from './SymbolTools'
import { keepVendorMesh, MAX_FILE_MB, readVendorFile, readVendorMesh, type LocalBody } from './vendor-body'

type Props = {
  def: PartTypeDefinition
  change: (def: PartTypeDefinition) => void
  tool: 'import' | 'symbol'
  index?: number
}
export type ToolProps = Props & { model: PartModel2 | PartModel3 }
type Imported = Extract<PartFeature2, { kind: 'imported' }>
const errorText = (e: unknown) => e instanceof Error ? e.message : 'Unable to read this file.'

function extentText({ min, max }: NonNullable<ReturnType<typeof importedBody>>['bounds']) {
  return ([0, 1, 2] as const).map(i => +(max[i] - min[i]).toFixed(2)).join(' × ')
}

export function AssetTools(props: Props) {
  const { def, index, tool } = props
  const model = def.model
  if (!model || !isSolidProgramModel(model)) return <p role="alert">Choose a solid program to edit.</p>
  if (tool === 'symbol') return <SymbolTools {...props} model={model} />
  const item = index === undefined ? undefined : model.features[index]
  if (index !== undefined && item?.kind !== 'imported') return <p role="alert">Select an imported body.</p>
  return <VendorBody {...props} key={item?.id ?? 'new'} model={model} initial={item?.kind === 'imported' ? item : undefined} />
}

function VendorBody({ def, model, initial, index, change }: ToolProps & { initial?: Imported }) {
  const [file, setFile] = useState<LocalBody | null>(null)
  const [reference, setReference] = useState<ImportedBodyRef>(initial?.body ?? { fileId: '', contentHash: '', format: 'obj', mmPerUnit: 1, upAxis: 'z' })
  const [name, setName] = useState(initial?.name ?? '')
  const [replace, setReplace] = useState(false)
  const [operation, setOperation] = useState<Imported['operation']>(initial?.operation ?? 'join')
  const [material, setMaterial] = useState(initial?.material ?? '')
  const [levels, setLevels] = useState(initial?.visibility ?? [...DETAIL_LEVELS])
  const [at, setAt] = useState(initial?.at ?? { x: 0, y: 0, z: 0 })
  const [turn, setTurn] = useState<Dim>(initial?.rotationDeg ?? 0)
  const [host, setHost] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const pinned = !!initial && !replace
  async function read(next: File) {
    const token = ++request.current
    setFile(null)
    setPending(true)
    setError('')
    try {
      const local = await readVendorFile(next)
      if (request.current !== token) return
      if (pinned && (initial.body.contentHash.replace(/^sha256:/i, '').toLowerCase() !== local.digest || initial.body.format !== local.format)) {
        throw new Error('The file does not match the saved body. Choose the original file or select Replace file first.')
      }
      if (!pinned) {
        const gltf = local.format !== 'obj'
        setReference({ format: local.format, fileId: 'local-' + local.digest, contentHash: 'sha256:' + local.digest,
          mmPerUnit: gltf ? 1000 : 1, upAxis: gltf ? 'y' : 'z' })
        if (!initial) setName(local.name.replace(/\.[^.]*$/, '').slice(0, 80))
      }
      setFile(local)
    } catch (e) { if (request.current === token) setError(errorText(e)) }
    finally { if (request.current === token) setPending(false) }
  }
  const body = useMemo(() => {
    try {
      if (file) return { mesh: readVendorMesh(file, reference.mmPerUnit, reference.upAxis ?? 'z') }
      if ((host || pinned) && reference.contentHash && reference.fileId) return { mesh: importedBody(reference, 'fine') }
      return { mesh: null }
    } catch (e) { return { mesh: null, problem: errorText(e) } }
  }, [file, reference, host, pinned])
  const params = [...def.typeParams, ...def.instanceParams]
  const submit = () => {
    if (pending || !body.mesh) return
    const candidate = featureSchema2.safeParse({
      kind: 'imported', id: initial?.id ?? freshId('import', model.features.map(f => f.id)), name: name.trim() || 'Vendor body',
      body: reference, at, rotationDeg: turn, operation, visibility: levels, material: material.trim() || undefined,
      ...(operation === 'join' && initial?.support ? { support: true } : {}),
    })
    if (!candidate.success) { setError(candidate.error.issues[0]?.message ?? 'Check the body fields.'); return }
    if (!initial && model.features.length >= 400) { setError('This part already has 400 features.'); return }
    const features = initial ? model.features.map((f, i) => i === index ? candidate.data : f) : [...model.features, candidate.data]
    try {
      if (file) keepVendorMesh(reference, body.mesh)
      setError('')
      change({ ...def, model: { ...model, features } })
    } catch (e) { setError(errorText(e)) }
  }
  return <div className="flex min-w-0 flex-col gap-3 text-xs" data-testid="pe-vendor-body">
    <h3 className="flex items-center gap-1.5 text-sm font-medium"><FileBox size={15} />Vendor body</h3>
    {initial && <label className="flex items-center gap-2">
      <Checkbox disabled={pending} checked={replace} onCheckedChange={v => {
        setReplace(v === true); setReference(initial.body); setFile(null); setHost(false); setError('')
      }} />Replace file</label>}
    {!pinned && <div className="flex gap-1">
      {['Local file', 'Host reference'].map((text, i) => <Button type="button" variant={host === !!i ? 'secondary' : 'outline'}
        key={text} aria-pressed={host === !!i} size="sm" disabled={pending}
        onClick={() => { setHost(!!i); setFile(null); setError('') }}>{text}</Button>)}
    </div>}
    {!host && <>
      <Input ref={input} type="file" hidden aria-label="Vendor model file" accept=".obj,.glb,.gltf"
        onChange={e => { const f = e.target.files?.[0]; if (f) void read(f); e.target.value = '' }} />
      <Button type="button" variant="outline" disabled={pending} onClick={() => input.current?.click()}
        className="flex h-auto w-full min-w-0 flex-col items-center gap-1 rounded-lg border-dashed bg-muted/40 px-2 py-4 text-xs font-normal whitespace-normal hover:bg-muted"
        onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) void read(f) }}>
        <Upload /><span className="max-w-full truncate font-semibold">{pending ? 'Checking file…' : file?.name ?? (pinned ? 'Reload matching file' : 'Drop a model or choose a file')}</span>
        OBJ, GLB or embedded glTF · {MAX_FILE_MB} MB
      </Button>
      <p className="text-muted-foreground">Local files stay in this tab. Only the reference is saved. Reopen with the same file on another computer or after reload.</p>
    </>}
    {host && <>
      <label className="block">Host file ID<Input value={reference.fileId} maxLength={200} onChange={e => setReference({ ...reference, fileId: e.target.value.trim() })} /></label>
      <label className="block">Content hash<Input value={reference.contentHash} maxLength={100} onChange={e => setReference({ ...reference, contentHash: e.target.value.trim() })} /></label>
      <label className="flex flex-col gap-1">Format
        <Select value={reference.format} onValueChange={v => setReference({ ...reference, format: v })}>
          <SelectTrigger size="sm" aria-label="Format" className="h-8 w-full min-w-0 bg-background">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {IMPORTED_BODY_FORMATS.map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}
          </SelectContent>
        </Select>
      </label>
    </>}
    {(host || file || pinned) && <>
      <div className="grid grid-cols-2 gap-2">
        <label>mm per unit<Input className="h-8" type="number" step="any" min={0} disabled={pinned} value={reference.mmPerUnit || ''}
          onChange={e => setReference({ ...reference, mmPerUnit: Number(e.target.value) })} /></label>
        <label className="flex flex-col gap-1">Up axis
          <Select disabled={pinned} value={reference.upAxis ?? 'z'}
            onValueChange={v => setReference({ ...reference, upAxis: v === 'y' ? 'y' : 'z' })}>
            <SelectTrigger size="sm" aria-label="Up axis" className="h-8 w-full min-w-0 bg-background">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="z">Z</SelectItem>
              <SelectItem value="y">Y</SelectItem>
            </SelectContent>
          </Select>
        </label>
      </div>
      {body.mesh ? <div className="rounded-md bg-muted p-2 tabular-nums" role="status">
        {extentText(body.mesh.bounds)} mm · {body.mesh.triangleCount.toLocaleString()} triangles
        <p className="truncate text-muted-foreground" title={reference.contentHash}>{reference.contentHash}</p>
      </div> : !body.problem && !pending && <p className="text-muted-foreground">This reference is not loaded. Load it in the host or choose a matching file.</p>}
      <label className="block">Body name<Input className="h-8" value={name} maxLength={80} onChange={e => setName(e.target.value)} /></label>
    </>}
    {body.mesh && <>
      <label className="flex flex-col gap-1">Operation
        <Select value={operation} onValueChange={v => setOperation(v as Imported['operation'])}>
          <SelectTrigger size="sm" aria-label="Operation" className="h-8 w-full min-w-0 bg-background">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="join">Add solid</SelectItem>
            <SelectItem value="cut" disabled={(index ?? model.features.length) === 0}>Cut void</SelectItem>
            <SelectItem value="intersect" disabled={(index ?? model.features.length) === 0}>Keep overlap</SelectItem>
          </SelectContent>
        </Select>
      </label>
      <details><summary className="cursor-pointer font-medium">Placement, material and detail</summary>
        <div className="mt-2 flex flex-col gap-2">
          {([['x', 'Forward'], ['y', 'Left'], ['z', 'Up']] as const).map(([key, label]) => <DimField key={key} id={'pe-import-' + key} label={label}
            params={params} value={at[key]} onChange={dim => setAt({ ...at, [key]: dim })} />)}
          <DimField id="pe-import-turn" label="Rotation" params={params} value={turn} unit="deg" onChange={setTurn} />
          <label className="block">Material<Input value={material} maxLength={80} onChange={e => setMaterial(e.target.value)} /></label>
          <Levels value={levels} set={setLevels} />
        </div>
      </details>
    </>}
    {!!(error || body.problem) && <p role="alert" className="text-destructive">{body.problem || error}</p>}
    <Button type="button" size="sm" disabled={!body.mesh || pending || !!error && !file && !host}
      className="w-full" onClick={submit}>{initial ? 'Update body' : 'Add body'}</Button>
  </div>
}
