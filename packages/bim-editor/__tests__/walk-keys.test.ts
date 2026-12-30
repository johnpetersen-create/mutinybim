import { arrowsBelongTo, nudgeKeyAction, walkKeyAction, WALKING_HINT } from '../src/editor/walk-keys'

function press(code: string, key = '', modifiers: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) {
  return { code, key, metaKey: false, ctrlKey: false, altKey: false, ...modifiers }
}

const WALK_LETTERS: [string, string][] = [
  ['KeyW', 'w'],
  ['KeyA', 'a'],
  ['KeyS', 's'],
  ['KeyD', 'd'],
  ['KeyE', 'e'],
  ['KeyQ', 'q'],
]

describe('the walk keys on the Building Model surface', () => {
  it('not walking: W starts a walk; the other letters stay the tool shortcuts (D routes, S splits)', () => {
    expect(walkKeyAction(press('KeyW', 'w'), false)).toBe('start')
    for (const [code, key] of WALK_LETTERS.slice(1)) expect(walkKeyAction(press(code, key), false)).toBeNull()
    expect(walkKeyAction(press('Escape', 'Escape'), false)).toBeNull()
  })

  it('walking: W A S D, E and Q all go to the camera', () => {
    for (const [code, key] of WALK_LETTERS) expect(walkKeyAction(press(code, key), true)).toBe('move')
    // Caps Lock or Shift change the character, not the key.
    expect(walkKeyAction(press('KeyW', 'W'), true)).toBe('move')
  })

  it('walking: Esc leaves the walk; every other key carries on to the tools (F fits, 5 switches projection, Del deletes)', () => {
    expect(walkKeyAction(press('Escape', 'Escape'), true)).toBe('stop')
    const others: [string, string][] = [['KeyP', 'p'], ['KeyF', 'f'], ['Digit5', '5'], ['Delete', 'Delete'], ['Space', ' '], ['KeyR', 'r'], ['ShiftLeft', 'Shift']]
    for (const [code, key] of others) expect(walkKeyAction(press(code, key), true)).toBeNull()
  })

  it('with Ctrl, Cmd or Alt held, a walk key is never for the camera (Ctrl+S saves, Ctrl+W closes the tab, Alt+Esc belongs to the system)', () => {
    for (const walking of [true, false]) {
      for (const [code, key] of WALK_LETTERS) {
        expect(walkKeyAction(press(code, key, { ctrlKey: true }), walking)).toBeNull()
        expect(walkKeyAction(press(code, key, { metaKey: true }), walking)).toBeNull()
        expect(walkKeyAction(press(code, key, { altKey: true }), walking)).toBeNull()
      }
      expect(walkKeyAction(press('Escape', 'Escape', { altKey: true }), walking)).toBeNull()
    }
  })

  it('the hint names the keys, the speed wheel and the way out', () => {
    expect(WALKING_HINT).toContain('W A S D')
    expect(WALKING_HINT).toContain('E and Q')
    expect(WALKING_HINT).toContain('right-button + scroll')
    expect(WALKING_HINT).toContain('Esc stops')
  })
})

describe('the arrow keys in the 3D view', () => {
  const key = (code: string, repeat = false) => ({ code, repeat })
  const now = { walking: false, selected: false, nudging: false }

  it('look around with nothing selected, and nudge what is selected', () => {
    expect(nudgeKeyAction(key('ArrowLeft'), now)).toBe('look')
    expect(nudgeKeyAction(key('ArrowLeft'), { ...now, selected: true })).toBe('nudge')
    expect(nudgeKeyAction(key('ArrowLeft', true), { ...now, selected: true, nudging: true })).toBe('nudge')
    expect(nudgeKeyAction(key('PageUp'), now)).toBeNull()
    // A panel goes on scrolling while the key is held.
    expect(nudgeKeyAction(key('PageDown', true), now)).toBeNull()
    expect(nudgeKeyAction(key('PageUp'), { ...now, selected: true })).toBe('nudge')
  })

  it('never move what is selected during a walk, nor when still held after it', () => {
    for (const code of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      expect(nudgeKeyAction(key(code), { walking: true, selected: true, nudging: false })).toBe('look')
      expect(nudgeKeyAction(key(code, true), { ...now, selected: true })).toBe('hold')
    }
    expect(nudgeKeyAction(key('PageUp'), { walking: true, selected: true, nudging: false })).toBe('hold')
  })

  it.each(['toolbar', 'spinbutton', 'treegrid'])('stay with a child of a %s', role => {
    const control = document.createElement('div')
    control.setAttribute('role', role)
    expect(arrowsBelongTo(control.appendChild(document.createElement('span')))).toBe(true)
    expect(arrowsBelongTo(document.createElement('button'))).toBe(false)
  })

  it('stay with a list, slider or dialog that has the focus', () => {
    document.body.innerHTML = '<div role="listbox"><i id="in"></i></div><button id="out"></button>'
    expect(arrowsBelongTo(document.getElementById('in'))).toBe(true)
    expect(arrowsBelongTo(document.getElementById('out'))).toBe(false)
    expect(arrowsBelongTo(document.body)).toBe(false)
    document.body.innerHTML = ''
  })
})
