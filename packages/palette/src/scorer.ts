/**
 * The fuzzy scorer of the palette. The idea comes from `command-score` (the scorer of cmdk):
 * each query letter must appear in order, and the score of a letter depends on where it is.
 * This is new code with no dependency.
 */

const CONTIGUOUS = 1
const WORD_START = 0.9
const OTHER = 0.3
const GAP = 0.005
const SEPARATOR = /[\s\-_./:]/

/** True when the letter at `k` starts the text or a word of it. */
const startsWord = (text: string, k: number) => k === 0 || SEPARATOR.test(text[k - 1] as string)

/**
 * A score from 0 (no match) to 1 (an empty query). An exact match gets the highest score that
 * a typed query can get.
 */
export function score(text: string, query: string): number {
  if (query === '') return 1
  const t = text.toLowerCase()
  const q = query.toLowerCase()
  const memo = new Map<number, number>()

  // The best score of the query from letter `i`, with the text from position `j`.
  const best = (i: number, j: number): number => {
    if (i === q.length) return 1
    const key = i * (t.length + 1) + j
    const known = memo.get(key)
    if (known !== undefined) return known
    let result = 0
    for (let k = t.indexOf(q[i] as string, j); k !== -1; k = t.indexOf(q[i] as string, k + 1)) {
      const apart = startsWord(t, k) ? WORD_START : Math.max(OTHER - GAP * (k - j), 0.1)
      const letter = k === j && i > 0 ? CONTIGUOUS : apart
      result = Math.max(result, letter * best(i + 1, k + 1))
    }
    memo.set(key, result)
    return result
  }

  const found = best(0, 0)
  if (found === 0) return 0
  // A longer text with the same letters is a weaker match: the exact title wins.
  return found * (0.9 + (0.1 * q.length) / t.length)
}

export interface Rankable {
  id: string
  title: string
  aliases?: readonly string[]
}

/** The score of a recent item is this much higher. */
const RECENT_BOOST = 0.25

/**
 * The items that match the query, best first. An alias match counts a bit less than a title
 * match. A recent item gets a higher score. Equal scores keep the order of the items.
 */
export function rank<T extends Rankable>(
  items: readonly T[],
  query: string,
  { recents = [] }: { recents?: readonly string[] } = {},
): T[] {
  return items
    .map((item, index) => {
      const value = Math.max(
        score(item.title, query),
        ...(item.aliases ?? []).map(alias => score(alias, query) * 0.95),
      )
      const boost = recents.includes(item.id) ? RECENT_BOOST : 0
      return { item, index, value: value > 0 ? value + boost : 0 }
    })
    .filter(entry => entry.value > 0)
    .sort((a, b) => b.value - a.value || a.index - b.index)
    .map(entry => entry.item)
}
