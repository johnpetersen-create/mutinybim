/** @jest-environment node */
import { lengthLabelText, measuredRuns, quantityRun } from '@permitzip/bim-kernel'
import { docToParagraphs, paragraphsToDoc } from '../src/editor/views-sheets/notes/note-doc'

it('keeps unchanged measured text editable and treats an overwritten dimension as literal text', () => {
  const runs = measuredRuns`Supply ${{ sizeMm: 508 }} by ${{ sizeMm: 254 }}.`
  const doc = paragraphsToDoc([{ runs }])
  expect(docToParagraphs(doc)).toEqual([{ runs }])
  const word = doc.content?.[0]?.content?.[0]
  const width = doc.content?.[0]?.content?.[1]
  if (!word || !width) throw new Error('Missing runs')
  word.text = 'Return '
  expect(docToParagraphs(doc)[0]?.runs[1]?.lengthLabel?.mm).toBe(508)
  width.text = 'TBD'
  const edited = docToParagraphs(doc)[0]?.runs
  expect(edited?.[0]).toEqual({ text: 'Return TBD by ' })
  expect(edited?.[1]?.lengthLabel?.mm).toBe(254)
})

it('keeps a measured value linked when a hard break follows it', () => {
  const runs = measuredRuns`Supply ${{ sizeMm: 508 }} by ${{ sizeMm: 254 }}.`
  const doc = paragraphsToDoc([{ runs: runs.map((run, i) => i === 1 ? { ...run, bold: true } : run) }])
  doc.content?.[0]?.content?.splice(2, 0, { type: 'hardBreak' })
  const saved = docToParagraphs(doc)
  expect(docToParagraphs(paragraphsToDoc(saved))).toEqual(saved)
  const line = saved[0]?.runs ?? []
  expect(line[2]).toEqual({ text: '\n', bold: true })
  const metric = line.map(run => run.lengthLabel ? lengthLabelText(run.lengthLabel, 'metric') : run.text).join('')
  expect(metric.replace(/\u00a0/g, ' ')).toBe('Supply 508 mm\n by 254 mm.')
})

it('preserves area and volume across editing but detaches a replaced value', () => {
  const runs = [quantityRun({ kind: 'area', value: 25 }, 'metric'), { text: ' per ' }, quantityRun({ kind: 'volume', value: 0.001 }, 'metric')]
  const doc = paragraphsToDoc([{ runs }])
  expect(docToParagraphs(doc)).toEqual([{ runs }])
  const volume = doc.content?.[0]?.content?.[2]
  if (!volume) throw new Error('Missing volume')
  volume.text = 'sample'
  expect(docToParagraphs(doc)[0]?.runs).toEqual([runs[0], { text: ' per sample' }])
})
