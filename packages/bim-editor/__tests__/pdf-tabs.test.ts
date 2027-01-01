// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react'
import { usePdfTabs } from '../src/editor/views-sheets/pdf-tabs'
import type { OpenItem } from '../src/editor/views-sheets/types'

test('PDF links open once after restore and tab memory is isolated by access, branch and file', () => {
  const pdf: OpenItem = { kind: 'pdf', id: 'drawing' }
  const plan: OpenItem = { kind: 'model', mode: 'plan' }
  const open = jest.fn()
  const consume = jest.fn()
  type Props = { scope: string | null; active: OpenItem }
  const { result, rerender } = renderHook(({ scope, active }: Props) =>
    usePdfTabs(scope, active, 'drawing', open, consume), { initialProps: { scope: null, active: plan } as Props })
  expect(open).not.toHaveBeenCalled()
  rerender({ scope: 'editor', active: plan })
  expect(open).toHaveBeenCalledWith(pdf)
  expect(consume).toHaveBeenCalledTimes(1)
  rerender({ scope: 'editor', active: pdf })
  act(() => result.current.rememberName('Source.pdf'))
  result.current.position.page = 8
  result.current.position.zoom = 1.25
  rerender({ scope: 'editor', active: plan })
  expect(result.current.name(pdf)).toBe('Source.pdf')
  rerender({ scope: 'editor', active: pdf })
  expect(result.current.name(pdf)).toBeUndefined()
  expect(result.current.position).toMatchObject({ page: 8, zoom: 1.25 })
  act(() => result.current.openForSelection('drawing', 5, ['item'], 'pinned'))
  expect(result.current.position).toEqual({ page: 5, ids: ['item'], pin: 'pinned' })
  act(() => result.current.openFromTree(pdf))
  expect(result.current.position).toEqual({})
  act(() => result.current.rememberName('Source.pdf'))
  rerender({ scope: null, active: pdf })
  rerender({ scope: 'editor', active: pdf })
  expect(result.current.name(pdf)).toBeUndefined()
  expect(result.current.position).toEqual({})
  expect(consume).toHaveBeenCalledTimes(1)
})
