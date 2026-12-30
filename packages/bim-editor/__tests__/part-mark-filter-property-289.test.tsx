/**
 * @jest-environment jsdom
 *
 * A plan's properties can mark only its own discipline's parts (`partMarkFilter`).
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import type { ViewElement } from '@permitzip/bim-kernel'
import { AnnotationsFields, type QuickProps } from '../src/editor/views-sheets/ViewPropertyFields'
import { extractTemplatePropsFromView } from '../src/editor/views-sheets/ViewTemplateSection'

type Props = NonNullable<ViewElement['props']>

function show(initial: Props, showDeviceMarks = true) {
  const sent: QuickProps[] = []
  function Harness() {
    const [props, setProps] = useState(initial)
    return (
      <AnnotationsFields
        showDeviceMarks={showDeviceMarks}
        props={props}
        canEdit
        setQuick={(patch) => {
          sent.push(patch)
          setProps((prev) => ({ ...prev, ...patch }) as Props)
        }}
      />
    )
  }
  render(<Harness />)
  return sent
}

test('a discipline plan can mark only its own parts, and all of them again', () => {
  const sent = show({ discipline: 'plumbing' })
  const box = screen.getByRole('checkbox', { name: 'Mark only Plumbing parts' })
  expect(box).not.toBeChecked()
  fireEvent.click(box)
  expect(box).toBeChecked()
  fireEvent.click(box)
  expect(sent).toEqual([{ partMarkFilter: { disciplines: ['plumbing'] } }, { partMarkFilter: null }])
})

test('says what a filter set by a script marks', () => {
  show({ partMarkFilter: { categories: ['mep.plumbing_fixture'] } })
  expect(screen.getByRole('checkbox', { name: /^Mark only Plumbing fixture/i })).toBeChecked()
})

test('has nothing to offer a plan of every discipline, or a section', () => {
  show({})
  show({ discipline: 'plumbing' }, false)
  expect(screen.queryByTestId('vp-part-mark-filter')).not.toBeInTheDocument()
})

test('a view template takes it with annotations', () => {
  const partMarkFilter = { disciplines: ['plumbing' as const] }
  expect(extractTemplatePropsFromView({ partMarkFilter }, ['annotations'])).toEqual({ partMarkFilter })
})
