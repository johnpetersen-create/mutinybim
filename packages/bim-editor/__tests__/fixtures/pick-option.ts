import { fireEvent, screen, within } from '@testing-library/react'

/** Use the rendered controls, including the list portalled outside its trigger. */
export function pickOption(name: string, option: string | RegExp) {
  const trigger = screen.getByRole('combobox', { name })
  fireEvent.keyDown(trigger, { key: 'Enter' })
  const list = within(screen.getByRole('listbox'))
  fireEvent.keyDown(list.getByRole('option', { name: option }), { key: 'Enter' })
}
