import { available, type Command, type CommandContext } from './command.ts'

const ORDER = ['ctrl', 'alt', 'shift', 'meta'] as const
const ALIASES: Record<string, string> = {
  control: 'ctrl',
  option: 'alt',
  cmd: 'meta',
  command: 'meta',
  esc: 'escape',
  return: 'enter',
  ' ': 'space',
}

/** True on macOS and iOS, where `Mod` is ⌘. */
export function isMac(): boolean {
  const nav = globalThis.navigator
  return /Mac|iPhone|iPad/.test(nav?.platform || nav?.userAgent || '')
}

/** The key name of one part of a binding: `Mod` made real, and an alias as its key. */
function keyName(part: string, mac: boolean): string {
  if (part === 'mod') return mac ? 'meta' : 'ctrl'
  return ALIASES[part] ?? part
}

/** A key binding in one form: lower case, the modifiers in one order, `Mod` made real. */
export function normalize(binding: string, mac = isMac()): string {
  const parts = binding.split('+').map(part => keyName(part.trim().toLowerCase(), mac))
  const key = parts.pop() ?? ''
  return [...ORDER.filter(name => parts.includes(name)), key].join('+')
}

/** True when Shift is one key of a chord with Ctrl or Meta, as in `Mod+Shift+7`. */
const shiftsChord = (event: KeyboardEvent) => event.shiftKey && (event.ctrlKey || event.metaKey)

/**
 * The key of a keyboard event. With Alt (Option on macOS) the key of a letter is another
 * letter, and with Alt or a Shift chord the key of a digit is a symbol: read them from the
 * code. Shift alone keeps the symbol, so a binding can name it (`Shift+$`).
 */
function keyOf(event: KeyboardEvent): string {
  const letter = /^Key([A-Z])$/.exec(event.code)?.[1]
  const digit = /^Digit(\d)$/.exec(event.code)?.[1]
  if (event.altKey && letter) return letter
  if ((event.altKey || shiftsChord(event)) && digit) return digit
  // Chrome sends a keydown event with no key when it fills a field.
  return event.key ?? ''
}

/** The binding of a keyboard event, in the form of `normalize()`. */
export function comboOf(event: KeyboardEvent): string {
  const modifiers = ORDER.filter(name => event[`${name}Key`])
  const name = keyOf(event).toLowerCase()
  return [...modifiers, ALIASES[name] ?? name].join('+')
}

const MAC_LABELS: Record<string, string> = {
  meta: '⌘',
  ctrl: '⌃',
  alt: '⌥',
  shift: '⇧',
  enter: '↵',
  escape: 'Esc',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  backspace: '⌫',
}
const OTHER_LABELS: Record<string, string> = {
  meta: 'Win',
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  enter: '↵',
  escape: 'Esc',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  backspace: 'Backspace',
}

/** The labels of the keys of a binding, for the platform: `['⌘', 'K']` or `['Ctrl', 'K']`. */
export function keyLabels(binding: string, mac = isMac()): string[] {
  const labels = mac ? MAC_LABELS : OTHER_LABELS
  return normalize(binding, mac)
    .split('+')
    .map(
      part =>
        labels[part] ??
        (part.length === 1 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)),
    )
}

/** True for an element that takes typed text. */
export function isField(element: Element | null | undefined): boolean {
  if (!element) return false
  if (element.closest('[contenteditable]:not([contenteditable="false"])')) return true
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)
}

export interface KeyPress {
  /** The binding of the event (`comboOf()`). */
  combo: string
  /** True when the focus is in a text field. */
  inField: boolean
  context: CommandContext
  mac?: boolean
}

/**
 * The command that a key press runs, or null (ADR 0008):
 * - a key in a field belongs to the field, unless the command sets `inFields`;
 * - a command with a `surface` answers only while that surface holds the focus;
 * - if two commands match, the command that needs the most context keys wins.
 */
export function resolveKey<C extends Command>(commands: readonly C[], press: KeyPress): C | null {
  const needs = (command: C) => command.needs?.length ?? 0
  // Of two commands that need the same number of keys, the first command wins.
  return commands
    .filter(command => answers(command, press))
    .reduce<C | null>((best, next) => (best && needs(best) >= needs(next) ? best : next), null)
}

/** True when the command answers the key press: its key, its field rule, its surface. */
function answers(command: Command, press: KeyPress): boolean {
  if (!command.keys?.some(key => normalize(key, press.mac) === press.combo)) return false
  if (press.inField && !command.inFields) return false
  if (command.surface && !press.context.surfaces.includes(command.surface)) return false
  return available(command, press.context)
}
