// SPDX-License-Identifier: Apache-2.0
import { Fragment, useState, type ReactNode } from 'react'
import { reviewPictureSchema, type ReviewPicture } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'

// Render a small Markdown subset directly as React nodes. Raw HTML stays text.
// Only an attached, checked raster can create an image. Never fetch a tracking URL.
function inline(text: string): ReactNode[] {
  const token = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|~~[^~\n]+~~|!?\[[^\]\n]+\]\([^()\s]+\))/g
  return text.split(token).map((part, index) => {
    if (index % 2 === 0) return part
    if (part.startsWith('`')) return <code key={index} className="rounded bg-muted px-1">{part.slice(1, -1)}</code>
    if (part.startsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>
    if (part.startsWith('*')) return <em key={index}>{part.slice(1, -1)}</em>
    if (part.startsWith('~~')) return <s key={index}>{part.slice(2, -2)}</s>
    const split = part.indexOf('](')
    const url = part.slice(split + 2, -1)
    if (part.startsWith('!') || !/^https?:\/\//i.test(url)) return part
    try {
      const href = new URL(url)
      if (href.username || href.password) return part
      return <a key={index} className="underline" rel="noopener noreferrer" target="_blank" href={href.href}>{part.slice(1, split)}</a>
    } catch { return part }
  })
}

export function ReviewMarkdown({ body }: { body: string }) {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  const list = /^\s*([-+*]|\d+\.)\s+(.+)$/
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const key = i
    if (/^```/.test(line)) {
      const code = []
      while (++i < lines.length && !/^```/.test(lines[i] ?? '')) code.push(lines[i])
      blocks.push(<pre key={key} className="overflow-auto rounded bg-muted p-2"><code>{code.join('\n')}</code></pre>)
      continue
    }
    const first = list.exec(line)
    if (first) {
      const ordered = first[1]?.endsWith('.')
      const items = [<li key={i}>{inline(first[2] ?? '')}</li>]
      while (i + 1 < lines.length) {
        const next = list.exec(lines[i + 1] ?? '')
        if (!next || next[1]?.endsWith('.') !== ordered) break
        items.push(<li key={++i}>{inline(next[2] ?? '')}</li>)
      }
      blocks.push(ordered
        ? <ol key={key} start={Number.parseInt(first[1] ?? '1', 10)} className="list-decimal pl-5">{items}</ol>
        : <ul key={key} className="list-disc pl-5">{items}</ul>)
    } else if (/^#{1,6} /.test(line)) {
      blocks.push(<h4 className="font-semibold" key={key}>{inline(line.replace(/^#+ /, ''))}</h4>)
    } else if (line.startsWith('> ')) {
      blocks.push(<blockquote key={key} className="border-l-2 pl-3 text-muted-foreground">{inline(line.slice(2))}</blockquote>)
    } else {
      blocks.push(<Fragment key={key}>{line ? <p className="whitespace-pre-wrap">{inline(line)}</p> : <br />}</Fragment>)
    }
  }
  return <div className="mt-1 space-y-1 [overflow-wrap:anywhere]">{blocks}</div>
}

export function ReviewFigure({ image }: { image: ReviewPicture }) {
  const [zoom, setZoom] = useState(false)
  const [failed, setFailed] = useState(false)
  const valid = reviewPictureSchema.safeParse(image)
  if (!valid.success || failed) return <p role="status">Picture unavailable</p>
  return <figure className="mt-2 min-w-0">
    <div className="max-h-[65vh] overflow-auto rounded border bg-muted">
      <img loading="lazy" decoding="async" src={valid.data.dataUrl} alt={valid.data.alt}
        className={zoom ? 'max-w-none' : 'max-w-full'} onError={() => setFailed(true)} />
    </div>
    <figcaption className="flex items-center justify-between gap-2 text-xs">
      <span className="break-words">{valid.data.alt}</span>
      <Button type="button" variant="outline" size="xs" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
        {zoom ? 'Fit picture' : 'Actual size'}
      </Button>
    </figcaption>
  </figure>
}
