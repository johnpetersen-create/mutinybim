/** Keys typed into a field (a dialog, the inspector) are the field's, never a shortcut's or a tool's. */
export function typingInField(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false
  return (target instanceof HTMLElement && target.isContentEditable) ||
    target.closest('input, textarea, select, [role="textbox"], [role="searchbox"]') !== null
}
