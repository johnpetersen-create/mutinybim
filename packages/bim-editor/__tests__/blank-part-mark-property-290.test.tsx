/**
 * @jest-environment jsdom
 *
 * A plan's properties can leave a part's blank mark blank (`typeMarkFallback`).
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

test('a plan can leave blank marks blank, and print type marks again', () => {
  const sent = show({})
  const box = screen.getByRole('checkbox', { name: 'Leave blank marks blank' })
  expect(box).not.toBeChecked()
  fireEvent.click(box)
  expect(box).toBeChecked()
  fireEvent.click(box)
  expect(sent).toEqual([{ typeMarkFallback: false }, { typeMarkFallback: true }])
})

test('a section has no such checkbox', () => {
  show({}, false)
  expect(screen.queryByTestId('vp-blank-marks')).not.toBeInTheDocument()
})

test('a view template takes it with annotations', () => {
  expect(extractTemplatePropsFromView({ typeMarkFallback: false }, ['annotations'])).toEqual({ typeMarkFallback: false })
})
