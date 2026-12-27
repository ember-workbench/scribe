// The filters of the tests on empty groups and on missing values (`Filter` of @scribe-ts/core). The
// tests of the adapters use them.
import type { Filter } from '../src/index.ts'

export const MYSTERY = { field: 'genre', op: 'eq', value: 'mystery' } as const satisfies Filter

const NONE: Filter = { or: [] }
const ALL: Filter = { and: [] }
const inNone: Filter = { field: 'genre', op: 'in', value: [] }
const notInNone: Filter = { field: 'genre', op: 'nin', value: [] }

/** Each filter matches nothing. */
export const NOTHING: [name: string, filter: Filter][] = [
  ['an empty or', NONE],
  ['an empty in', inNone],
  ['a not of an empty and', { not: ALL }],
  ['a not of an empty nin', { not: notInNone }],
  ['a double not of an empty or', { not: { not: NONE } }],
  ['an and with an empty or', { and: [MYSTERY, NONE] }],
  ['an and with an empty in', { and: [inNone, MYSTERY] }],
  ['an and of an empty and and an empty or', { and: [ALL, NONE] }],
  ['an or of an empty or and an empty in', { or: [NONE, inNone] }],
  ['a not of an or with an empty and', { not: { or: [MYSTERY, ALL] } }],
]

/** Each filter matches each document. */
export const EVERYTHING: [name: string, filter: Filter][] = [
  ['an empty and', ALL],
  ['an empty nin', notInNone],
  ['a not of an empty or', { not: NONE }],
  ['a not of an empty in', { not: inNone }],
  ['a double not of an empty and', { not: { not: ALL } }],
  ['an or with an empty and', { or: [MYSTERY, ALL] }],
  ['an or with an empty nin', { or: [notInNone, MYSTERY] }],
  ['an or of an empty or and an empty and', { or: [NONE, ALL] }],
  ['an and of an empty and and an empty nin', { and: [ALL, notInNone] }],
  ['a not of an and with an empty or', { not: { and: [MYSTERY, NONE] } }],
]

/** Each filter matches the same documents as `MYSTERY`. */
export const ONLY_MYSTERY: [name: string, filter: Filter][] = [
  ['an and with an empty and', { and: [MYSTERY, ALL] }],
  ['an and with an empty nin', { and: [notInNone, MYSTERY] }],
  ['an or with an empty or', { or: [NONE, MYSTERY] }],
  ['an or with an empty in', { or: [MYSTERY, inNone] }],
]

// The types refuse these values. An app with no type check can give them.
const leaf = (op: string, value: unknown) => ({ field: 'genre', op, value }) as unknown as Filter

/** Filters with a value that is no text, no number and no boolean. */
export const NO_VALUE: [name: string, filter: Filter][] = [undefined, null, NaN].flatMap(
  (value): [string, Filter][] => [
    ...['eq', 'neq', 'in', 'nin', 'lt', 'lte', 'gt', 'gte'].map((op): [string, Filter] => [
      `${op} ${value}`,
      leaf(op, value),
    ]),
    [`in a list with ${value}`, leaf('in', ['mystery', value])],
    [`nin a list with ${value}`, leaf('nin', [value])],
    [`a not of eq ${value}`, { not: leaf('eq', value) }],
    [`an and with eq ${value}`, { and: [MYSTERY, leaf('eq', value)] }],
    [`an or with eq ${value}`, { or: [ALL, leaf('eq', value)] }],
  ],
)

/** In SQL, a comparison with null matches nothing. Only a `neq` finds the documents with a value. */
export const NULL_IN_SQL: [name: string, filter: Filter][] = [undefined, null].flatMap(
  (value): [string, Filter][] => [
    ...['eq', 'in', 'nin', 'lt', 'lte', 'gt', 'gte'].map((op): [string, Filter] => [
      `${op} ${value}`,
      leaf(op, value),
    ]),
    [`a not of eq ${value}`, { not: leaf('eq', value) }],
  ],
)

const range = (op: 'lt' | 'lte' | 'gt' | 'gte', value: number): Filter => ({
  field: 'year',
  op,
  value,
})
const equal = (op: 'eq' | 'neq', value: number): Filter => ({ field: 'year', op, value })
const list = (op: 'in' | 'nin', value: number[]): Filter => ({ field: 'year', op, value })

/** No document has an infinite number, because JSON has none. Each filter matches nothing. */
export const INFINITE_NOTHING: [name: string, filter: Filter][] = [
  ['lt -Infinity', range('lt', -Infinity)],
  ['lte -Infinity', range('lte', -Infinity)],
  ['gt Infinity', range('gt', Infinity)],
  ['gte Infinity', range('gte', Infinity)],
  ['eq Infinity', equal('eq', Infinity)],
  ['eq -Infinity', equal('eq', -Infinity)],
  ['in a list of infinite numbers', list('in', [Infinity, -Infinity])],
  ['an and with lte -Infinity', { and: [MYSTERY, range('lte', -Infinity)] }],
  ['a not of neq Infinity', { not: equal('neq', Infinity) }],
  ['a not of nin Infinity', { not: list('nin', [Infinity]) }],
]

/** Each filter matches each document. */
export const INFINITE_EVERYTHING: [name: string, filter: Filter][] = [
  ['neq Infinity', equal('neq', Infinity)],
  ['nin a list of infinite numbers', list('nin', [Infinity, -Infinity])],
  ['a not of eq Infinity', { not: equal('eq', Infinity) }],
  ['a not of lte -Infinity', { not: range('lte', -Infinity) }],
]

/** Each filter matches the documents that have the field `year`. */
export const INFINITE_BOUND: [name: string, filter: Filter][] = [
  ['lt Infinity', range('lt', Infinity)],
  ['lte Infinity', range('lte', Infinity)],
  ['gt -Infinity', range('gt', -Infinity)],
  ['gte -Infinity', range('gte', -Infinity)],
]

/** A list with a finite and an infinite number is the list of the finite one. */
export const INFINITE_IN_LIST = {
  in: list('in', [1965, Infinity]),
  nin: list('nin', [1965, Infinity]),
}
