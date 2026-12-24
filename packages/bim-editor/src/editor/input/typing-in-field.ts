/** Keys typed into a field (a dialog, the inspector) are the field's, never a shortcut's or a tool's. */
export function typingInField(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}
