'use client'

import { activeCategoryRegistry, elementCategoryChain, elementViewCategory, VIEW_CATEGORY_LABELS, type BimElement, type CategoryId, type ModelState, type ViewCategory, type ViewElement, type ViewPropsPatch } from '@permitzip/bim-kernel'
import { Box, ClipboardCopy, ClipboardPaste, Contrast, EyeOff, Focus, Layers, PencilRuler, Pin, PinOff, Spline, Tags } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { isElementPinnedInModel, resolve3dPinCommands } from './pin-commands'

export { isElementPinnedInModel, resolve3dPinCommands }

/** Compute the `set_view_properties` patch to hide one or more elements individually in a 3D/model view. */
export function resolve3dHideElementsPatch(
  view: Pick<ViewElement, 'props'> | null | undefined,
  elementIds: readonly string[],
): { readonly hiddenElementIds: readonly string[]; readonly addedCount: number } {
  const existing = view?.props?.hiddenElementIds ?? []
  const next = [...existing]
  let addedCount = 0
  for (const id of elementIds) {
    if (!next.includes(id)) {
      next.push(id)
      addedCount += 1
    }
  }
  return { hiddenElementIds: next, addedCount }
}

/** Humanize a dotted/underscored custom kind or class id (e.g. `civil.grading_surface` -> `Grading surface`). */
function humanizeCategoryId(id: string): string {
  const leaf = id.includes('.') ? id.slice(id.indexOf('.') + 1) : id
  const spaced = leaf.replace(/[_-]+/g, ' ').trim()
  return spaced ? `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}` : id
}

/**
 * Compute the `set_view_properties` patch to hide an element's category in a 3D view.
 * Handles both built-in `ViewCategory` kinds (via `hiddenCategories`) AND add-on / custom
 * kinds such as `civil.grading_surface` (via `categoryOverrides[catId].visible = false`).
 */
export function resolve3dHideCategoryPatch(
  model: Pick<ModelState, 'elements'>,
  view: Pick<ViewElement, 'props'> | null | undefined,
  el: BimElement,
): { readonly categoryId: CategoryId; readonly label: string; readonly patch: ViewPropsPatch; readonly alreadyHidden: boolean } {
  const viewCat: ViewCategory | null = elementViewCategory(model.elements, el)
  if (viewCat) {
    const hidden = view?.props?.hiddenCategories ?? []
    const alreadyHidden = hidden.includes(viewCat)
    const next: ViewCategory[] = alreadyHidden ? [...hidden] : [...hidden, viewCat]
    return {
      categoryId: viewCat,
      label: VIEW_CATEGORY_LABELS[viewCat],
      patch: { hiddenCategories: next },
      alreadyHidden,
    }
  }
  const registry = activeCategoryRegistry()
  const chain = elementCategoryChain(model.elements, el, registry)
  const explicitClass = 'classId' in el && typeof el.classId === 'string' ? el.classId : null
  const categoryId: CategoryId = chain[0] ?? explicitClass ?? el.kind
  const regEntry = registry.get(categoryId)
  const label = regEntry?.label ?? humanizeCategoryId(categoryId)
  const existingOverrides = (view?.props?.categoryOverrides ?? {}) as NonNullable<ViewPropsPatch['categoryOverrides']>
  const current = existingOverrides[categoryId]
  const alreadyHidden = current?.visible === false
  return {
    categoryId,
    label,
    patch: {
      categoryOverrides: {
        ...existingOverrides,
        [categoryId]: { ...(current ?? {}), visible: false },
      },
    },
    alreadyHidden,
  }
}

interface Props {
  /** Canvas pixels from its top-left where the right-click landed; null when closed. */
  readonly at: { readonly x: number; readonly y: number } | null
  readonly onClose: () => void
  /** What is selected, in words ("Supply duct 12 × 8"); null when nothing is. */
  readonly selectionLabel: string | null
  /** Why the 3D actions can't run (null when they can). */
  readonly blocked?: string | null
  /** 3D only: absent on a drawing, which hides the 3D group. */
  readonly onCrop?: () => void
  readonly onNewView?: () => void
  /** 3D visibility actions: hide or grey (halftone) the selected element(s) or hide their category in the active 3D view. */
  readonly visibility?: {
    readonly hideElement: { readonly label?: string; readonly blocked: string | null; readonly run: () => void }
    readonly greyElement?: { readonly label?: string; readonly blocked: string | null; readonly run: () => void }
    readonly hideCategory: { readonly label: string; readonly blocked: string | null; readonly run: () => void }
  } | null
  /** 3D pin/lock toggle for the selected element(s), shown alongside Hide in this view. */
  readonly pin?: {
    readonly pinned: boolean
    readonly label: string
    readonly blocked: string | null
    readonly run: () => void
  } | null
  /** A placed part is selected: open its type in the part editor (blocked says why not); null for anything else. */
  readonly editDefinition?: { readonly blocked: string | null; readonly run: () => void } | null
  /** Copy the selected parts (Ctrl+C); `blocked` says why not. */
  readonly copy?: { readonly blocked: string | null; readonly run: () => void } | null
  /** Paste what was copied (Ctrl+V); `blocked` says why not. */
  readonly paste?: { readonly blocked: string | null; readonly run: () => void } | null
  /** Drawings: Spread tags (2+ tags), and Straighten leader for one tag with a hand-bent leader (`use-tag-elbows`). */
  readonly tags?: {
    readonly spread: { readonly blocked: string | null; readonly run: () => void }
    readonly straighten: { readonly blocked: string | null; readonly run: () => void } | null
  } | null
}

/** Right-click (without dragging) on the 3D canvas or a drawing: what you can do with the selection. Esc or a click away closes it. */
export function SelectionContextMenu({ at, onClose, selectionLabel, blocked = null, onCrop, onNewView, visibility = null, pin = null, editDefinition, copy, paste, tags }: Props) {
  const clipboardWhy = copy?.blocked ?? paste?.blocked ?? null
  const visibilityWhy = visibility?.hideElement.blocked ?? visibility?.greyElement?.blocked ?? visibility?.hideCategory.blocked ?? pin?.blocked ?? null
  return (
    <DropdownMenu open={at !== null} onOpenChange={(open) => !open && onClose()} modal={false}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="pointer-events-none absolute size-0" style={{ left: at?.x ?? 0, top: at?.y ?? 0 }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={2} data-testid="selection-context-menu">
        <DropdownMenuLabel className="max-w-64 truncate text-xs text-muted-foreground">{selectionLabel ?? 'Nothing selected'}</DropdownMenuLabel>
        {onCrop && onNewView && (
          <>
            <DropdownMenuGroup>
              <DropdownMenuItem disabled={blocked !== null} onSelect={onCrop} data-testid="context-crop-3d-to-selection">
                <Focus />
                Crop 3D view to selection
              </DropdownMenuItem>
              <DropdownMenuItem disabled={blocked !== null} onSelect={onNewView} data-testid="context-new-3d-view-of-selection">
                <Box />
                New 3D view of selection
              </DropdownMenuItem>
            </DropdownMenuGroup>
            {blocked && <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground">{blocked}</DropdownMenuLabel>}
          </>
        )}
        {(visibility || pin) && (
          <>
            {onCrop && onNewView && <DropdownMenuSeparator />}
            <DropdownMenuGroup>
              {visibility && (
                <>
                  <DropdownMenuItem
                    disabled={visibility.hideElement.blocked !== null}
                    onSelect={visibility.hideElement.run}
                    title={visibility.hideElement.blocked ?? undefined}
                    data-testid="context-hide-element-in-view"
                  >
                    <EyeOff />
                    {visibility.hideElement.label ?? 'Hide in this view'}
                  </DropdownMenuItem>
                  {visibility.greyElement && (
                    <DropdownMenuItem
                      disabled={visibility.greyElement.blocked !== null}
                      onSelect={visibility.greyElement.run}
                      title={visibility.greyElement.blocked ?? undefined}
                      data-testid="context-grey-element-in-view"
                    >
                      <Contrast />
                      {visibility.greyElement.label ?? 'Grey in this view (halftone)'}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    disabled={visibility.hideCategory.blocked !== null}
                    onSelect={visibility.hideCategory.run}
                    title={visibility.hideCategory.blocked ?? undefined}
                    data-testid="context-hide-category-in-view"
                  >
                    <Layers />
                    {visibility.hideCategory.label}
                  </DropdownMenuItem>
                </>
              )}
              {pin && (
                <DropdownMenuItem
                  disabled={pin.blocked !== null}
                  onSelect={pin.run}
                  title={pin.blocked ?? undefined}
                  data-testid="context-pin-element"
                >
                  {pin.pinned ? <PinOff /> : <Pin />}
                  {pin.label}
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            {visibilityWhy && (
              <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground" data-testid="context-visibility-why">
                {visibilityWhy}
              </DropdownMenuLabel>
            )}
          </>
        )}
        {tags && (
          <>
            {onCrop && onNewView && <DropdownMenuSeparator />}
            <DropdownMenuGroup>
              <DropdownMenuItem disabled={tags.spread.blocked !== null} onSelect={tags.spread.run} title={tags.spread.blocked ?? undefined} data-testid="context-spread-tags">
                <Tags />
                Spread tags
              </DropdownMenuItem>
              {tags.straighten && (
                <DropdownMenuItem disabled={tags.straighten.blocked !== null} onSelect={tags.straighten.run} title={tags.straighten.blocked ?? undefined} data-testid="context-straighten-leader">
                  <Spline />
                  Straighten leader
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            {(tags.spread.blocked ?? tags.straighten?.blocked) && (
              <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground" data-testid="context-tags-why">
                {[tags.spread.blocked, tags.straighten?.blocked].filter(Boolean).join(' · ')}
              </DropdownMenuLabel>
            )}
          </>
        )}
        {editDefinition && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem disabled={editDefinition.blocked !== null} onSelect={editDefinition.run} data-testid="context-edit-part-definition">
                <PencilRuler />
                Edit definition
              </DropdownMenuItem>
            </DropdownMenuGroup>
            {editDefinition.blocked && <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground">{editDefinition.blocked}</DropdownMenuLabel>}
          </>
        )}
        {(copy || paste) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {copy && (
                <DropdownMenuItem disabled={copy.blocked !== null} onSelect={copy.run} data-testid="context-copy-parts">
                  <ClipboardCopy />
                  Copy
                  <DropdownMenuShortcut>⌘C</DropdownMenuShortcut>
                </DropdownMenuItem>
              )}
              {paste && (
                <DropdownMenuItem disabled={paste.blocked !== null} onSelect={paste.run} data-testid="context-paste-parts">
                  <ClipboardPaste />
                  Paste
                  <DropdownMenuShortcut>⌘V</DropdownMenuShortcut>
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            {clipboardWhy && <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground" data-testid="context-clipboard-why">{clipboardWhy}</DropdownMenuLabel>}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
