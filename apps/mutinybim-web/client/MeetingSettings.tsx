import { useEffect, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { Button, Card, Field, Input, Label, NativeSelect, Switch } from '@permitzip/bim-ui'
import {
  defaults,
  schedule,
  settingsAnswer,
  planPresentation,
  slide,
  type Slide,
  type Presentation,
  type Schedule,
} from '../src/booking-contract'
import { ask, message, ok, team } from './booking-api'

type Settings = z.infer<typeof settingsAnswer>
const row = 'flex flex-wrap items-center gap-3'
const stack = 'flex flex-col gap-4'
const card = 'flex flex-col gap-4 p-5'
const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
function control(title: string, el: ReactNode) {
  return (
    <Field>
      <Label className="flex flex-col gap-1.5">
        {title}
        {el}
      </Label>
    </Field>
  )
}
function time(m: number) {
  return [Math.floor(m / 60), m % 60].map((n) => String(n).padStart(2, '0')).join(':')
}
function Hours({ rule, set }: { rule: Schedule; set: (s: Schedule) => void }) {
  const update = (i: number, change: Partial<Schedule['hours'][number]>) =>
    set({ ...rule, hours: rule.hours.map((h, k) => (k === i ? { ...h, ...change } : h)) })
  const number = (title: string, k: Exclude<keyof Schedule, 'zone' | 'hours' | 'off'>, min: number, max: number) =>
    control(
      title,
      <Input
        type="number"
        required
        value={rule[k]}
        min={min}
        max={max}
        onChange={(e) => set({ ...rule, [k]: Number(e.target.value) })}
      />,
    )
  return (
    <>
      {control(
        'Time zone',
        <Input required list="zones" value={rule.zone} onChange={(e) => set({ ...rule, zone: e.target.value })} />,
      )}
      <datalist id="zones">
        {Intl.supportedValuesOf('timeZone').map((zone) => (
          <option key={zone}>{zone}</option>
        ))}
      </datalist>
      <div className="grid gap-3 sm:grid-cols-2">
        {number('Meeting length (minutes)', 'minutes', 5, 240)}
        {number('Start every (minutes)', 'interval', 5, 240)}
        {number('Buffer before (minutes)', 'before', 0, 1440)}
        {number('Buffer after (minutes)', 'after', 0, 1440)}
        {number('Minimum notice (minutes)', 'notice', 0, 43200)}
        {number('Book ahead (days)', 'days', 1, 90)}
        {number('Bookings per day', 'limit', 1, 100)}
      </div>
      <h3 className="font-semibold">Weekly hours</h3>
      {rule.hours.map((h, i) => (
        <div className={row} key={i}>
          <NativeSelect
            aria-label="Day"
            className="w-32"
            value={h.day}
            onChange={(e) => update(i, { day: Number(e.target.value) })}
          >
            {days.map((d, k) => (
              <option key={d} value={k}>
                {d}
              </option>
            ))}
          </NativeSelect>
          {(['from', 'to'] as const).map((field) => (
            <Input
              type="time"
              key={field}
              required
              className="w-32"
              aria-label={field}
              value={time(h[field])}
              onChange={(e) => {
                const [hh, mm] = e.target.value.split(':').map(Number)
                update(i, { [field]: (hh ?? 0) * 60 + (mm ?? 0) })
              }}
            />
          ))}
          <Button
            variant="ghost"
            type="button"
            onClick={() => set({ ...rule, hours: rule.hours.filter((_, k) => k !== i) })}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        disabled={rule.hours.length >= 28}
        onClick={() => set({ ...rule, hours: [...rule.hours, { day: 1, from: 540, to: 1020 }] })}
      >
        Add another time range
      </Button>
      {control(
        'Days off (YYYY-MM-DD, separated by commas)',
        <Input
          defaultValue={rule.off.join(', ')}
          onChange={(e) =>
            set({
              ...rule,
              off: e.target.value
                .split(',')
                .map((d) => d.trim())
                .filter(Boolean),
            })
          }
        />,
      )}
    </>
  )
}

// Resize locally and strip source metadata. The authority validates the encoded bytes again.
async function prepareSlide(file: File): Promise<Slide> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024)
    throw new Error('Choose a JPEG, PNG or WebP under 12 MB.')
  const picture = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const ratio = Math.min(1, 1600 / Math.max(picture.width, picture.height))
    canvas.width = Math.max(1, Math.round(picture.width * ratio))
    canvas.height = Math.max(1, Math.round(picture.height * ratio))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Unable to resize the picture.')
    context.drawImage(picture, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.87, 0.72, 0.54, 0.38]) {
      const image = canvas.toDataURL('image/jpeg', quality)
      if (image.length <= 600000) return { image, label: 'AI concept', caption: '' }
    }
    throw new Error('Try a smaller picture.')
  } finally {
    picture.close()
  }
}

function LinkForm({ data }: { data: Settings }) {
  const replace = new URLSearchParams(location.search).get('replace')
  const model = new URLSearchParams(location.search).get('model') ?? ''
  const [org, setOrg] = useState(data.groups.length === 1 ? (data.groups[0]?.id ?? '') : '')
  const [mode, pickMode] = useState<Presentation['model']>('none')
  const [pictures, setPictures] = useState<Slide[]>([])
  const [processing, resize] = useState(false)
  function edit(index: number, patch: Partial<Slide>) {
    setPictures((items) => items.map((item, i) => (index === i ? { ...item, ...patch } : item)))
  }
  async function save(form: FormData) {
    const album = pictures.length
      ? (await ask({ action: 'album', model, slides: pictures }, z.object({ album: z.uuid() }))).album
      : undefined
    const presentation = planPresentation(mode, mode, album)
    if (replace) {
      await ask({ action: 'present', id: replace, presentation }, ok)
      tell('Preview replaced. Anyone with the original link will see this version.')
      return
    }
    const result = await ask(
      {
        action: 'create',
        title: String(form.get('title')),
        team: org,
        model,
        preview: mode !== 'none',
        presentation,
        duration: Number(form.get('duration')) || null,
      },
      z.looseObject({ url: z.url() }),
    )
    setUrl(result.url)
    tell('')
  }
  const [url, setUrl] = useState('')
  const [notice, tell] = useState('')
  const [pending, wait] = useState(false)
  if (replace && !data.links.some((item) => item.id === replace && item.model === model))
    return <p>This meeting link is unavailable.</p>
  if (!replace && (!data.connected || !data.configured))
    return (
      <Card className={card}>
        Connect your Google Calendar before generating a link.
        <Button asChild>
          <a href="/meet/settings" target="_blank" rel="noreferrer">
            Meeting settings
          </a>
        </Button>
        <Button variant="outline" onClick={() => location.reload()}>
          Check connection
        </Button>
      </Card>
    )
  if (url)
    return (
      <Card className={card}>
        <h2 className="text-xl font-semibold">Meeting link ready</h2>
        <Input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Meeting link" />
        <div className={row}>
          <Button
            onClick={() =>
              void navigator.clipboard.writeText(url).then(
                () => tell('Copied'),
                () => tell('Select the link to copy it.'),
              )
            }
          >
            Copy link
          </Button>
          <Button asChild variant="outline">
            <a target="_blank" href={url} rel="noreferrer">
              Open booking page
            </a>
          </Button>
        </div>
        <span role="status">{notice}</span>
        <p>
          Save this address now. Revoke it any time in{' '}
          <a className="underline" href="/meet/settings">
            Meeting settings
          </a>
          .
        </p>
      </Card>
    )
  return (
    <form
      className={stack}
      onSubmit={(e) => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        wait(true)
        tell('')
        void save(form)
          .catch((err) => tell(message(err)))
          .finally(() => wait(false))
      }}
    >
      <Card className={card}>
        <h2 className="text-lg font-semibold">{replace ? 'Replace meeting preview' : 'Generate meeting link'}</h2>
        <p className="break-all text-sm">Project · {data.project ?? model}</p>
        {!replace && (
          <>
            {control('Meeting title', <Input required name="title" maxLength={90} defaultValue="Project review" />)}
            {control(
              'Brand and defaults',
              <NativeSelect value={org} onChange={(e) => setOrg(e.target.value)}>
                <option value="">Personal</option>
                {data.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </NativeSelect>,
            )}
            {control(
              'Meeting length',
              <NativeSelect name="duration">
                <option value="">Use meeting settings</option>
                {[15, 30, 45, 60, 90, 120].map((m) => (
                  <option key={m} value={m}>
                    {m} minutes
                  </option>
                ))}
              </NativeSelect>,
            )}
          </>
        )}
        <div className={stack}>
          <h3 className="font-semibold">Project preview</h3>
          <p className="text-sm">
            Add up to three images you have permission to share. Guests can browse them without loading a model.
          </p>
          {pictures.map((picture, i) => (
            <div key={i} className={row}>
              <img
                className="h-20 w-24 rounded-(--mutiny-radius) object-cover"
                src={picture.image}
                alt={'Preview ' + (i + 1)}
              />
              <div className="flex min-w-40 flex-1 flex-col gap-2">
                <NativeSelect
                  aria-label={'Image type ' + (i + 1)}
                  value={picture.label}
                  onChange={(e) => edit(i, { label: slide.shape.label.parse(e.target.value) })}
                >
                  {slide.shape.label.options.map((label) => (
                    <option key={label}>{label}</option>
                  ))}
                </NativeSelect>
                <Input
                  aria-label={'Caption ' + (i + 1)}
                  placeholder="Optional caption"
                  maxLength={100}
                  value={picture.caption}
                  onChange={(e) => edit(i, { caption: e.target.value })}
                />
              </div>
              <Button
                variant="outline"
                type="button"
                onClick={() => setPictures((old) => old.filter((_, j) => j !== i))}
              >
                Remove
              </Button>
            </div>
          ))}
          {pictures.length < 3 &&
            control(
              'Project images',
              <Input
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp"
                disabled={processing || pending}
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? [])
                  e.target.value = ''
                  if (files.length + pictures.length > 3) {
                    tell('Choose up to three images.')
                    return
                  }
                  resize(true)
                  tell('')
                  void Promise.all(files.map(prepareSlide))
                    .then((items) => setPictures((old) => [...old, ...items]))
                    .catch((err) => tell(message(err)))
                    .finally(() => resize(false))
                }}
              />,
            )}
          {control(
            '3D model',
            <NativeSelect
              value={mode}
              onChange={(e) =>
                pickMode(e.target.value === 'tour' ? 'tour' : e.target.value === 'wireframe' ? 'wireframe' : 'none')
              }
            >
              <option value="none">{pictures.length ? 'Images only' : 'No 3D preview'}</option>
              <option value="wireframe">Interactive wireframe</option>
              <option value="tour">Live tour and walkthrough</option>
            </NativeSelect>,
          )}
          <p className="text-sm">
            {mode === 'none'
              ? 'No model data is shared on the booking page.'
              : 'Both 3D options share all guest-visible model data, including future changes. Use a shell-only project or branch to limit detail. Wireframe changes the display only.'}
          </p>
          <p className="text-sm">
            Anyone with the link can see the project name, availability and selected media for 90 days and can save a
            copy.
          </p>
          {replace && (
            <p className="text-sm">
              This replaces all current images and 3D settings for the existing link. Bookings stay in place.
            </p>
          )}
        </div>
        <p className="text-sm">
          Confirmed guests receive a separate invitation to walk and talk with you in this project at meeting time.
        </p>
        <Button disabled={pending || processing}>
          {processing ? 'Preparing images…' : replace ? 'Replace preview' : 'Generate meeting link'}
        </Button>
        <p role="alert">{notice}</p>
      </Card>
    </form>
  )
}

function Edit({ data }: { data: Settings }) {
  const [brand, setBrand] = useState(data.brand)
  const [rule, setRule] = useState(
    data.schedule ?? { ...defaults, zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  )
  const [personal, override] = useState(!!data.schedule || !!team)
  const [status, tell] = useState('')
  const [links, setLinks] = useState(data.links)
  const google = new URLSearchParams(location.search).get('google')
  return (
    <>
      <div className={row}>
        <Button asChild variant={team ? 'outline' : 'default'}>
          <a href="/meet/settings">My settings</a>
        </Button>
        {data.groups
          .filter((g) => g.admin)
          .map((g) => (
            <Button key={g.id} asChild variant={team === g.id ? 'default' : 'outline'}>
              <a href={'/meet/settings?team=' + g.id}>{g.name}</a>
            </Button>
          ))}
      </div>
      {!team && (
        <Card className={card}>
          <h2 className="text-lg font-semibold">Google Calendar</h2>
          <p>
            {data.connected
              ? 'Connected · Checking your primary calendar for conflicts.'
              : 'Connect your primary calendar to check availability and send invitations.'}
          </p>
          {google === 'failed' && <p role="alert">Connection failed. Grant both calendar permissions and try again.</p>}
          {!data.configured ? (
            <p>This server needs Google Calendar credentials and an encryption key. See the web app setup guide.</p>
          ) : (
            <div className={row}>
              <Button
                onClick={() =>
                  void ask({ action: 'connect' }, z.looseObject({ redirect: z.url() }))
                    .then((r) => location.assign(r.redirect))
                    .catch((e) => tell(message(e)))
                }
              >
                {data.connected ? 'Reconnect' : 'Connect Google Calendar'}
              </Button>
              {data.connected && (
                <Button
                  variant="outline"
                  onClick={() =>
                    void ask({ action: 'disconnect' }, ok)
                      .then(() => location.assign('/meet/settings'))
                      .catch((e) => tell(message(e)))
                  }
                >
                  Disconnect
                </Button>
              )}
            </div>
          )}
        </Card>
      )}
      <form
        className={stack}
        onSubmit={(e) => {
          e.preventDefault()
          if (personal && !schedule.safeParse(rule).success)
            return tell('Check the time zone, hours and dates. Each range must end after it starts.')
          void ask({ action: 'save', team, brand, schedule: personal ? rule : null }, ok)
            .then(() => tell('Meeting settings saved.'))
            .catch((err) => tell(message(err)))
        }}
      >
        <Card className={card}>
          <h2 className="text-lg font-semibold">{team ? 'Organization' : 'Personal'} branding</h2>
          <p>Shown on booking pages and scheduled meeting lobbies.</p>
          {control(
            'Display name',
            <Input maxLength={80} value={brand.name} onChange={(e) => setBrand({ ...brand, name: e.target.value })} />,
          )}
          {control(
            'Accent color',
            <Input
              placeholder="Use Mutiny colors"
              pattern="#[0-9a-fA-F]{6}"
              value={brand.accent}
              onChange={(e) => setBrand({ ...brand, accent: e.target.value })}
            />,
          )}
          {control(
            'Logo or photo · PNG, JPEG or WebP, up to 135 KB',
            <Input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (!file) return
                if (file.size > 135000) return tell('Choose a picture up to 135 KB.')
                const reader = new FileReader()
                reader.onload = () => setBrand((b) => ({ ...b, picture: String(reader.result) }))
                reader.readAsDataURL(file)
              }}
            />,
          )}
          {brand.picture && (
            <div className={row}>
              <img className="h-14 max-w-44 object-contain" src={brand.picture} alt="Brand" />
              <Button type="button" variant="ghost" onClick={() => setBrand({ ...brand, picture: '' })}>
                Remove picture
              </Button>
            </div>
          )}
        </Card>
        <Card className={card}>
          <h2 className="text-lg font-semibold">{team ? 'Default availability' : 'Availability'}</h2>
          {!team && (
            <Label className={row}>
              <Switch checked={personal} onCheckedChange={override} />
              Override organization hours and meeting defaults
            </Label>
          )}
          {personal ? (
            <Hours rule={rule} set={setRule} />
          ) : (
            <p>
              Each link uses its organization’s schedule. Without one, meetings are 30 minutes, Monday to Friday, 9–5
              Eastern time.
            </p>
          )}
        </Card>
        <Button>Save meeting settings</Button>
      </form>
      {status && (
        <p role="status" className="sticky bottom-0 bg-(--mutiny-panel) p-3">
          {status}
        </p>
      )}
      {!team && (
        <Card className={card}>
          <h2 className="text-lg font-semibold">My meeting links</h2>
          <p>Revoking a link closes its appointment lobbies too. Cancel any scheduled events in Google Calendar.</p>
          {links.map((l) => (
            <div key={l.id} className={row}>
              <div className="min-w-0 flex-1 break-all">
                <strong>{l.title}</strong>
                <p>
                  {l.model} · Expires {new Date(l.expires).toLocaleDateString()}
                </p>
              </div>
              <Button asChild variant="outline">
                <a href={'/meet/link?model=' + encodeURIComponent(l.model) + '&replace=' + l.id}>Replace preview</a>
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  if (confirm('Revoke this link and its lobbies?'))
                    void ask({ action: 'revoke', id: l.id }, ok)
                      .then(() => setLinks((old) => old.filter((r) => r.id !== l.id)))
                      .catch((e) => tell(message(e)))
                }}
              >
                Revoke
              </Button>
            </div>
          ))}
        </Card>
      )}
    </>
  )
}
export function MeetingSettings() {
  const [data, setData] = useState<Settings>()
  const [problem, tell] = useState('')
  useEffect(() => {
    const model = new URLSearchParams(location.search).get('model')
    void ask({ action: 'settings', team, ...(model ? { model } : {}) }, settingsAnswer)
      .then(setData)
      .catch((e) => tell(message(e)))
  }, [])
  return (
    <main className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 py-8">
        <div className={row}>
          <Button variant="link" asChild>
            <a href="/meet">← Meet</a>
          </Button>
          <h1 className="text-2xl font-semibold">Meeting settings</h1>
        </div>
        {data ? (
          location.pathname === '/meet/link' ? (
            <LinkForm data={data} />
          ) : (
            <Edit data={data} />
          )
        ) : (
          <p role="status">{problem || 'Loading…'}</p>
        )}
      </div>
    </main>
  )
}
