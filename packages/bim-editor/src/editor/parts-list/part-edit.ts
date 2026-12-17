import { partGroupName, type PartTypeDefinition } from '@permitzip/bim-kernel'
import type { CatalogEntry } from '../model-session'
import { canSketchScript, editableInPartEditor } from '../part-editor/draft'

function scriptHelp(definition: PartTypeDefinition): string | null {
  if (editableInPartEditor(definition)) return null
  const lead = `${partGroupName(definition)} is made by a script.`
  if (canSketchScript(definition)) return lead + ' Open it in Library and choose Edit a copy.'
  const model = definition.model
  if (model && 'schema' in model) {
    if (model.schema === 3) return lead + ' Use its script to edit moving parts.'
    const body = model.features.find(f => f.kind !== 'extrude' && f.kind !== 'revolve')
    if (body) {
      const name = body.kind === 'imported' ? 'imported shape' : body.kind
      return lead + ` Use its script to edit the ${name}.`
    }
  }
  return lead + ' Run its script again to change it.'
}

/** Why a part's type can't open in the part editor, in plain words; null when it can. */
export function partEditBlockedReason(entry: CatalogEntry, canEdit: boolean): string | null {
  const name = partGroupName(entry.definition)
  if (!canEdit) return `You can't change parts in this model, so ${name} can't open in the part editor.`
  if (!entry.definition.model && entry.definition.geometry.length) return null
  if (entry.definition.model === undefined) return `${name} is a simple shape with no part drawing to open. Use New part to draw your own.`
  return scriptHelp(entry.definition)
}

/** Why a placed part's type can't open in the part editor (Properties button, right-click menu, ribbon); null when it can. */
export function partTypeEditBlockedReason(definition: PartTypeDefinition | null): string | null {
  if (definition && !definition.model && definition.geometry.length) return null
  if (!definition?.model) return 'This part comes from the starter catalog and has no drawn shape to edit. Use New part to draw one.'
  return scriptHelp(definition)
}
