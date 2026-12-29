/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { readReviewFile } from '../src/editor/pull-requests/read-review-file'
import { ReviewFigure, ReviewMarkdown } from '../src/editor/pull-requests/ReviewMarkdown'

test('review text formats lists, inline code, headings and links without executing markup', () => {
  const body = [
    '## Return line', '- **Clearance** at `V-02`', '- [Plan](https://example.org/plan)',
    '<img src=x onerror=alert(1)>', '[bad](javascript:alert)', '![pixel](https://example.org/track)',
    '```', '**keep this literal**', '```',
  ].join('\n')
  render(<ReviewMarkdown body={body} />)
  expect(screen.getByRole('heading')).toHaveTextContent('Return line')
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
  expect(screen.getByText('Clearance').tagName).toBe('STRONG')
  expect(screen.getByText('V-02').tagName).toBe('CODE')
  expect(screen.getByText('**keep this literal**')).toBeVisible()
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.org/plan')
  expect(screen.queryByRole('img')).toBeNull()
})

test('only inline review pictures load, with a caption and a zoom control', () => {
  const alt = 'Valve behind door'
  const { rerender } = render(<ReviewFigure image={{ alt, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGP4/x8AAwAB//wl3FEAAAAASUVORK5CYII=' }} />)
  expect(screen.getByRole('img')).toHaveAttribute('alt', alt)
  fireEvent.click(screen.getByRole('button', { name: 'Actual size' }))
  expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'true')
  rerender(<ReviewFigure image={{ alt, dataUrl: 'https://example.org/pixel' }} />)
  expect(screen.queryByRole('img')).toBeNull()
})

test('a mislabeled or oversized raster is rejected before bitmap decoding', async () => {
  const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGP4/x8AAwAB//wl3FEAAAAASUVORK5CYII='), c => c.charCodeAt(0))
  const file = (type: string) => Object.assign(new File([bytes], 'crop', { type }), { arrayBuffer: async () => bytes.buffer })
  await expect(readReviewFile(file('image/jpeg'))).rejects.toThrow('valid PNG or JPEG')
  new DataView(bytes.buffer).setUint32(16, 50000)
  await expect(readReviewFile(file('image/png'))).rejects.toThrow('4096 pixels')
})
