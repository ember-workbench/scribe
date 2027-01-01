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

/** A key binding in one form: lower case, the modifiers in one order, `Mod` made real. */
export function normalize(binding: string, mac = isMac()): string {
  const parts = binding
    .split('+')
    .map(part => part.trim().toLowerCase())
    .map(part => (part === 'mod' ? (mac ? 'meta' : 'ctrl') : (ALIASES[part] ?? part)))
  const key = parts.pop() ?? ''
  const modifiers = ORDER.filter(name => parts.includes(name))
  return [...modifiers, ALIASES[key] ?? key].join('+')
}

/** The binding of a keyboard event, in the form of `normalize()`. */
export function comboOf(event: KeyboardEvent): string {
  // With Alt (Option on macOS) the key is another letter: read the letter from the code.
  const fromCode = /^Key([A-Z])$/.exec(event.code)?.[1] ?? /^Digit(\d)$/.exec(event.code)?.[1]
  const key = event.altKey && fromCode ? fromCode : event.key
  const modifiers = ORDER.filter(name => event[`${name}Key`])
  const name = key.toLowerCase()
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

/** True when the command takes the key press. */
function answers(command: Command, { combo, inField, context, mac }: KeyPress): boolean {
  return (
    (command.keys ?? []).some(key => normalize(key, mac) === combo) &&
    (!inField || command.inFields === true) &&
    (!command.surface || context.surfaces.includes(command.surface)) &&
    available(command, context)
  )
}

const needCount = (command: Command) => command.needs?.length ?? 0

/**
 * The command that a key press runs, or null (ADR 0008):
 * - a key in a field belongs to the field, unless the command sets `inFields`;
 * - a command with a `surface` answers only while that surface holds the focus;
 * - if two commands match, the command that needs the most context keys wins.
 */
export function resolveKey<C extends Command>(commands: readonly C[], press: KeyPress): C | null {
  let winner: C | null = null
  for (const command of commands)
    if (answers(command, press) && (!winner || needCount(command) > needCount(winner)))
      winner = command
  return winner
}
