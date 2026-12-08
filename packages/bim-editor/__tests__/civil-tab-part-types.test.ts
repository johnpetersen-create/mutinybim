// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Every Civil tab tool that places a part asks for a part type the Showcase
 * model holds. A tool can only arm a type that is in the open model's
 * catalog, so an id nothing is saved under leaves its button answering
 * "That part isn't in the catalog."
 *
 * Fails before this fix: Storm inlet asked for "civil-inlet-curb" and Shrub
 * for "civil-shrub", while the types are saved as "civil-inlet-grate" and
 * "civil-shrub-mass".
 */
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { elementsOfKind } from '@permitzip/bim-kernel'
import { civilTab, type CivilAction, type CivilRibbon } from '../src/editor/civil/civil-tab'

const idle: CivilAction = { run: () => undefined, blocked: null }

/** The part type each place tool asks its workflow host for, by the tool's label. */
function placeToolTypes(): { readonly label: string; readonly typeId: string }[] {
  const asked: { label: string; typeId: string }[] = []
  const ribbon: CivilRibbon = {
    routePipe: idle,
    placePart: (typeId, label) => {
      asked.push({ label, typeId })
      return idle
    },
    browseCatalog: idle,
    openSchedule: () => idle,
  }
  civilTab(ribbon, { id: 'select', label: 'Select', commands: [] })
  return asked
}

describe('Civil tab place tools', () => {
  it('each asks for a part type the Showcase model holds', () => {
    installFirstPartyAddOns()
    const model = createShowcaseDemoModel('showcase-demo')
    const held = new Set<string>(elementsOfKind(model.elements, 'part_type').map((t) => t.id))

    const tools = placeToolTypes()
    expect(tools.length).toBeGreaterThanOrEqual(11)
    expect(tools.filter((t) => !held.has(t.typeId))).toEqual([])
  })

  it('Shrub and Storm inlet ask for the ids their part types are saved under', () => {
    const byLabel = new Map(placeToolTypes().map((t) => [t.label, t.typeId]))
    expect(byLabel.get('shrub')).toBe('civil-shrub-mass')
    expect(byLabel.get('storm inlet')).toBe('civil-inlet-grate')
  })
})
