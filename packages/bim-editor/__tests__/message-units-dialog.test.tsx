/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, asRevision, type ModelState } from '@permitzip/bim-kernel'
import { MutinyThemeProvider, mutinyDarkTheme, mutinyDefaultTheme } from '@permitzip/bim-ui'
import { MessageUnitsDialog } from '../src/editor/organization/MessageUnitsDialog'

const model: ModelState = { modelId: 'message-units-test', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }

describe('Message units dialog', () => {
  it.each(['light', 'dark'] as const)('saves the chosen model setting in %s mode', (colorScheme) => {
    const submit = jest.fn(() => null)
    const close = jest.fn()
    render(<MutinyThemeProvider colorScheme={colorScheme}>
      <MessageUnitsDialog model={model} canEdit blockedReason="" submit={submit} onClose={close} />
    </MutinyThemeProvider>)
    const dialog = screen.getByRole('dialog', { name: 'Message units' })
    expect(dialog.textContent).toContain('linked measurements in drawing notes')
    const themeRoot = dialog.closest<HTMLElement>('[data-mutiny-root]')
    const backdrop = themeRoot?.querySelector('[data-slot="dialog-backdrop"]')
    const theme = colorScheme === 'dark' ? mutinyDarkTheme : mutinyDefaultTheme
    expect(themeRoot?.dataset.mutinyScheme).toBe(colorScheme)
    expect(themeRoot?.style.getPropertyValue('--mutiny-surface')).toBe(theme.colors.surface)
    expect(themeRoot?.style.getPropertyValue('--mutiny-panel')).toBe(theme.colors.panel)
    expect(backdrop?.className).toContain('bg-(--mutiny-surface)/80')
    expect(dialog.className).toContain('bg-(--mutiny-panel)')
    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Lengths in messages' })
    expect(select.value).toBe('imperial')
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save changes' })
    expect(save.disabled).toBe(true)
    fireEvent.change(select, { target: { value: 'metric' } })
    fireEvent.click(save)
    expect(submit).toHaveBeenCalledWith({ type: 'set_model_unit_system', unitSystem: 'metric', expected: 'imperial' }, 'Change message units')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('lets viewers see the model setting without editing it', () => {
    const metric: ModelState = { ...model, settings: { ...model.settings, unitSystem: 'metric' } }
    render(<MessageUnitsDialog model={metric} canEdit={false} blockedReason="You can view this model." submit={jest.fn()} onClose={jest.fn()} />)
    const select = screen.getByRole<HTMLSelectElement>('combobox')
    expect(select.value).toBe('metric')
    expect(select.disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
  })

  it('can dismiss the shared dialog with Escape or the close button', () => {
    const close = jest.fn()
    render(<MutinyThemeProvider><MessageUnitsDialog model={model} canEdit blockedReason="" submit={jest.fn()} onClose={close} /></MutinyThemeProvider>)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }))
    expect(close).toHaveBeenCalledTimes(2)
  })

  it('reports a refused write and keeps the dialog open', () => {
    const close = jest.fn()
    render(<MessageUnitsDialog model={model} canEdit blockedReason="" submit={() => 'The setting changed on Main.'} onClose={close} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'metric' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(screen.getByRole('alert').textContent).toBe('The setting changed on Main.')
    expect(close).not.toHaveBeenCalled()
  })
})
