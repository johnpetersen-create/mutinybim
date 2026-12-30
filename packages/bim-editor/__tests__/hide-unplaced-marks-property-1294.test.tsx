/**
 * @jest-environment jsdom
 *
 * A plan's properties can hide section and elevation marks of views not placed on a sheet (`hideUnplacedMarks`).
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

test('a plan can hide unplaced section & elevation marks and show them again', () => {
  const sent = show({})
  const box = screen.getByRole('checkbox', { name: 'Hide unplaced section & elevation marks' })
  expect(box).not.toBeChecked()
  fireEvent.click(box)
  expect(box).toBeChecked()
  fireEvent.click(box)
  expect(sent).toEqual([{ hideUnplacedMarks: true }, { hideUnplacedMarks: false }])
})

test('a section has no hide-unplaced-marks checkbox', () => {
  show({}, false)
  expect(screen.queryByTestId('vp-hide-unplaced-marks')).not.toBeInTheDocument()
})

test('a view template carries hideUnplacedMarks under annotations', () => {
  expect(extractTemplatePropsFromView({ hideUnplacedMarks: true }, ['annotations'])).toEqual({ hideUnplacedMarks: true })
})
