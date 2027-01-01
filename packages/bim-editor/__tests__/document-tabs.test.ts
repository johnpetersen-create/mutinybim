import { closeOpenTab, documentTabText, openItemKey, restoredTabSession, retainOpenTabs, sameTabList, withOpenedTab } from '../src/editor/views-sheets/document-tabs'
import { readOpenTabs, writeOpenTabs } from '../src/editor/views-sheets/last-open-view'
import type { OpenItem } from '../src/editor/views-sheets/types'

const model: OpenItem = { kind: 'model', mode: '3d' }
const plan: OpenItem = { kind: 'model', mode: 'plan' }
const level1: OpenItem = { kind: 'view', id: 'v-l1' }
const section: OpenItem = { kind: 'view', id: 'v-sec' }
const sheet: OpenItem = { kind: 'sheet', id: 's-m101' }
const roof: OpenItem = { kind: 'sheet', id: 's-m201' }

const index = {
  views: [
    { id: 'v-l1', name: 'Level 1' },
    { id: 'v-sec', name: 'Section 1' },
  ],
  sheets: [
    { id: 's-m101', number: 'M1.01', title: 'First floor HVAC' },
    { id: 's-m201', number: 'M2.01', title: 'Roof plan' },
  ],
}

describe('document tabs', () => {
  test('opening adds a tab at the end and leaves an open one where it is', () => {
    const opened = withOpenedTab(withOpenedTab([sheet], level1), sheet)
    expect(opened).toEqual([sheet, level1])
    expect(openItemKey(level1)).toBe('view:v-l1')
    expect(openItemKey(model)).toBe('model:3d')
  })

  test('closing the tab on screen shows the one beside it, and the last tab stays', () => {
    const tabs = [sheet, level1, roof, section]
    expect(closeOpenTab(tabs, level1, level1)).toEqual({ tabs: [sheet, roof, section], active: roof, closed: true })
    expect(closeOpenTab(tabs, section, section)).toEqual({ tabs: [sheet, level1, roof], active: roof, closed: true })
    expect(closeOpenTab(tabs, sheet, level1)).toEqual({ tabs: [level1, roof, section], active: level1, closed: true })
    expect(closeOpenTab([plan], plan, plan)).toEqual({ tabs: [plan], active: plan, closed: false })
  })

  test('a removed view drops out of the strip, and the open one stays listed', () => {
    const kept = retainOpenTabs([sheet, level1, { kind: 'view', id: 'gone' }], index, level1)
    expect(kept).toEqual([sheet, level1])
    expect(sameTabList(retainOpenTabs([sheet, level1], index, level1), [sheet, level1])).toBe(true)
    expect(retainOpenTabs([], null, model)).toEqual([model])
  })

  test('a plan opening keeps the plan in front and brings a saved strip back around it', () => {
    expect(restoredTabSession([sheet, level1], level1, true)).toEqual({ tabs: [sheet, level1, plan], active: plan })
    expect(restoredTabSession([sheet, plan, level1], level1, true)).toEqual({ tabs: [sheet, plan, level1], active: plan })
    expect(restoredTabSession([], level1, true)).toBeNull()
    expect(restoredTabSession([], level1, false)).toEqual({ tabs: [level1], active: level1 })
    expect(restoredTabSession([sheet, level1], level1, false)).toEqual({ tabs: [sheet, level1], active: level1 })
  })

  test('a sheet tab is its number, and a view tab is its name', () => {
    expect(documentTabText(sheet, index)).toEqual({ kindLabel: 'Sheet', label: 'M1.01', title: 'M1.01 First floor HVAC' })
    expect(documentTabText(level1, index)).toEqual({ kindLabel: 'View', label: 'Level 1', title: 'Level 1' })
    expect(documentTabText(plan, index).label).toBe('Top-down plan')
  })

  test('PDFs share the tab strip, survive index changes and persist only their id', () => {
    const pdf = { kind: 'pdf', id: 's-m101' } as const
    const scope = { projectId: 'pdf-demo', userId: 'reader' }
    const tabs = withOpenedTab(withOpenedTab([sheet], pdf), pdf)
    expect(tabs).toEqual([sheet, pdf])
    expect(retainOpenTabs(tabs, index, sheet)).toEqual(tabs)
    expect(documentTabText(pdf, index, 'Source.pdf').label).toEqual('Source.pdf')
    expect(documentTabText(pdf, index).label).toEqual('PDF')
    expect(closeOpenTab(tabs, pdf, pdf).active).toEqual(sheet)
    const unsafe = { ...pdf, name: 'Private.pdf' }
    writeOpenTabs(scope, [sheet, pdf, unsafe])
    expect(readOpenTabs(scope)).toEqual(tabs)
  })

  test('open tabs persist per project and ignore a broken value', () => {
    const scope = { projectId: 'proj-42', modelId: 'model-7', userId: 'u-1' }
    localStorage.clear()
    expect(readOpenTabs(scope)).toBeNull()
    writeOpenTabs(scope, [sheet, level1, roof])
    expect(readOpenTabs(scope)).toEqual([sheet, level1, roof])
    expect(readOpenTabs({ ...scope, modelId: 'model-8' })).toBeNull()
    localStorage.setItem('mutinybim:open-tabs:v1:proj-42:model-7:u-1', '{')
    expect(readOpenTabs(scope)).toBeNull()
  })
})
