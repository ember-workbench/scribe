// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { comboOf, isField, keyLabels, normalize, resolveKey } from '../src/keys.ts'
import { Command } from '../src/command.ts'

describe('normalize', () => {
  it('writes Mod as Meta on macOS and as Control on other platforms', () => {
    expect(normalize('Mod+Shift+K', true)).toBe('shift+meta+k')
    expect(normalize('Mod+Shift+K', false)).toBe('ctrl+shift+k')
  })

  it('puts the modifiers in one order', () => {
    expect(normalize('shift+ctrl+alt+a', false)).toBe('ctrl+alt+shift+a')
  })
})

describe('comboOf', () => {
  it('reads a keyboard event', () => {
    const event = new KeyboardEvent('keydown', { key: 'K', metaKey: true, shiftKey: true })
    expect(comboOf(event)).toBe('shift+meta+k')
  })

  it('reads the key of a letter from its code when Alt changes the letter', () => {
    const event = new KeyboardEvent('keydown', { key: 'å', code: 'KeyA', altKey: true })
    expect(comboOf(event)).toBe('alt+a')
  })
})

describe('keyLabels', () => {
  it('shows symbols on macOS and words on other platforms', () => {
    expect(keyLabels('Mod+Shift+K', true)).toEqual(['⇧', '⌘', 'K'])
    expect(keyLabels('Mod+Shift+K', false)).toEqual(['Ctrl', 'Shift', 'K'])
    expect(keyLabels('Alt+Enter', true)).toEqual(['⌥', '↵'])
  })
})

describe('isField', () => {
  it('knows inputs, text areas and editable elements', () => {
    const div = document.createElement('div')
    div.setAttribute('contenteditable', 'true')
    expect(isField(document.createElement('input'))).toBe(true)
    expect(isField(document.createElement('textarea'))).toBe(true)
    expect(isField(div)).toBe(true)
    expect(isField(document.createElement('button'))).toBe(false)
    expect(isField(null)).toBe(false)
  })
})

describe('resolveKey', () => {
  class Rename extends Command {
    static id = 'note.rename'
    static title = 'Rename'
    static keys = ['Mod+E']
    static needs = ['note']
    run() {
      return undefined
    }
  }
  class Edit extends Command {
    static id = 'page.edit'
    static title = 'Edit'
    static keys = ['Mod+E']
    run() {
      return undefined
    }
  }
  class EditComment extends Command {
    static id = 'comment.edit'
    static title = 'Edit comment'
    static keys = ['Mod+E']
    static needs = ['note', 'comment']
    run() {
      return undefined
    }
  }
  class Save extends Command {
    static id = 'save'
    static title = 'Save'
    static keys = ['Mod+S']
    static inFields = true
    run() {
      return undefined
    }
  }
  class Bold extends Command {
    static id = 'bold'
    static title = 'Bold'
    static keys = ['Mod+B']
    static surface = 'editor'
    run() {
      return undefined
    }
  }
  class Hidden extends Command {
    static id = 'x'
    static title = 'X'
    static keys = ['Mod+X']
    run() {
      return undefined
    }
    allowed() {
      return false
    }
  }
  const commands = [Edit, Rename, EditComment, Save, Bold, Hidden].map(C => new C())
  const at = (combo: string, values: Record<string, string> = {}, extra = {}) =>
    resolveKey(commands, {
      combo,
      mac: false,
      inField: false,
      context: { values, surfaces: [] },
      ...extra,
    })?.id

  it('gives the command whose key matches', () => {
    expect(at('ctrl+e')).toBe('page.edit')
    expect(at('ctrl+q')).toBeUndefined()
  })

  it('gives the command that needs the most context keys', () => {
    expect(at('ctrl+e', { note: '1' })).toBe('note.rename')
    expect(at('ctrl+e', { note: '1', comment: '4' })).toBe('comment.edit')
  })

  it('leaves a key in a field to the field, unless the command sets inFields', () => {
    expect(at('ctrl+e', {}, { inField: true })).toBeUndefined()
    expect(at('ctrl+s', {}, { inField: true })).toBe('save')
  })

  it('answers a surface command only while its surface has the keys', () => {
    expect(at('ctrl+b')).toBeUndefined()
    expect(at('ctrl+b', {}, { context: { values: {}, surfaces: ['editor'] } })).toBe('bold')
  })

  it('skips a command that the host does not allow', () => {
    expect(at('ctrl+x')).toBeUndefined()
  })
})
