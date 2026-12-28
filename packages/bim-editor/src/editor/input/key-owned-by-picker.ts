/** Pickers, menus and dialogs: their own keys (Enter picks an option, a letter jumps to one). */
const PICKER_SELECTOR = '[role=combobox], [role=listbox], [role=option], [role=menu], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=dialog], [role=alertdialog], [aria-haspopup]:not([aria-haspopup=false])'

/** A key aimed at a focused picker or overlay outside the drawing, which typed length entry must not take. */
export function keyOwnedByPicker(target: EventTarget | null, paper: Element | null = null): boolean {
  if (!(target instanceof Element)) return false
  const owner = target.closest(PICKER_SELECTOR)
  return owner !== null && !(paper !== null && owner.contains(paper))
}
