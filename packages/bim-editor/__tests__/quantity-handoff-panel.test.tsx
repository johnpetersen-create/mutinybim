/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MutinyThemeProvider, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { DEFAULT_SETTINGS, asElementId, asRevision, type Wall } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'
import { QuantityHandoffButton } from '../src/editor/schedules/QuantityHandoff'

const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync' })

const wall: Wall = { kind: 'wall', id: asElementId('wall'), version: 1, authoredRev: {}, start: { x: 0, y: 0 },
  end: { x: 5000, y: 0 }, thickness: 200, height: 3000, wallType: 'Test' }

function Subject({ withWall = false }: { readonly withWall?: boolean }) {
  const container = useMutinyPortalContainer()
  return <PortalContainerProvider container={container}><EditorHostProvider host={host}>
    <QuantityHandoffButton projectId="demo" model={{ modelId: 'demo', revision: asRevision(8), elements: withWall ? { wall } : {}, connections: [], settings: DEFAULT_SETTINGS }}
      submit={jest.fn()} editBlocked={null} />
  </EditorHostProvider></PortalContainerProvider>
}

it('retains the selected wall and allowances across PDF tab visits and clears the plan on edit', async () => {
  render(<MutinyThemeProvider colorScheme="light"><Subject withWall /></MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Quantity handoff' }))
  await screen.findByRole('button', { name: 'Download quantity snapshot (JSON)' })
  const row = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Allowance model row' })
  const selected = row().options[1]?.value ?? (() => { throw new Error("Missing wall allowance row") })()
  const waste = () => screen.getByRole('spinbutton', { name: 'Waste allowance (%)' })
  const pack = () => screen.getByRole('spinbutton', { name: 'Area per package (m²)' })
  fireEvent.change(row(), { target: { value: selected } })
  fireEvent.change(waste(), { target: { value: '10' } })
  fireEvent.change(pack(), { target: { value: '5' } })
  fireEvent.click(screen.getByRole('button', { name: 'Preview allowance' }))
  fireEvent.click(screen.getByRole('button', { name: 'PDF measurements' }))
  expect(screen.queryByRole('combobox', { name: 'Allowance model row' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Preflight and export' }))
  expect(row()).toHaveValue(selected)
  expect(waste()).toHaveValue(10)
  expect(pack()).toHaveValue(5)
  expect(screen.getByRole('button', { name: 'Preview allowance' })).toBeEnabled()
  expect(screen.getByText('Full packages').nextElementSibling).toHaveTextContent('4')
  fireEvent.change(waste(), { target: { value: '0' } })
  expect(screen.queryByTestId('quantity-allowance')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Preview allowance' }))
  expect(screen.getByText('Full packages').nextElementSibling).toHaveTextContent('3')
})

it.each(['light', 'dark'] as const)('preflights declared scope and reports an unavailable PDF source in %s', async (colorScheme) => {
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="handoff-theme"><Subject /></MutinyThemeProvider>)
  expect(screen.getByTestId('handoff-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  fireEvent.click(screen.getByRole('button', { name: 'Quantity handoff' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Download quantity snapshot (JSON)' })).toBeTruthy())
  expect(screen.getByText(/No scope declared/)).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: 'Expected quantity' }), { target: { value: 'Perimeter insulation' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add scope item' }))
  expect(screen.getByText('Perimeter insulation')).toBeTruthy()
  expect(screen.getByText('uncovered')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'PDF measurements' }))
  expect(screen.getByText(/No PDF underlays/)).toBeTruthy()
})
