import { refinedFacets, type Refinements, type SearchParams } from './search-state.ts'

/** The values of the query params, as a controller keeps them. */
export interface SearchUrlValues {
  q?: string | null
  page?: number | string | null
  refine?: string | null
}

/**
 * Links the query, the page and the facet refinements of `<Search>` to three query params:
 * `q`, `page` and `refine` (the refinements as JSON). A default value is left out of the URL.
 *
 *   const params = searchQueryParams<'genre'>()
 *   class BooksController extends Controller {
 *     queryParams = params.keys
 *     @tracked q = null; @tracked page = null; @tracked refine = null
 *     update = (state) => Object.assign(this, params.serialize(state))
 *   }
 *
 * Give `params.parse(this)` to `@q`, `@page` and `@refinements`, and `this.update` to `@onChange`.
 */
export function searchQueryParams<F extends string = string>() {
  return {
    keys: ['q', 'page', 'refine'] as const,

    serialize(state: SearchParams<F>): {
      q: string | null
      page: number | null
      refine: string | null
    } {
      const refined = refinedFacets(state.refinements)
      return {
        q: state.q === '' ? null : state.q,
        page: state.page > 1 ? state.page : null,
        refine: refined.length === 0 ? null : JSON.stringify(Object.fromEntries(refined)),
      }
    },

    parse(values: SearchUrlValues): SearchParams<F> {
      const page = Number(values.page ?? 1)
      return {
        q: values.q ?? '',
        page: Number.isInteger(page) && page > 0 ? page : 1,
        refinements: parseRefinements<F>(values.refine),
      }
    },
  }
}

/** Reads the refinements from the URL. The URL is user input, so a wrong value gives none. */
function parseRefinements<F extends string>(text: string | null | undefined): Refinements<F> {
  if (!text) return {}
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return {}
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const refinements: Record<string, string[]> = {}
  for (const [field, values] of Object.entries(value)) {
    if (!Array.isArray(values)) continue
    const strings = values.filter((v): v is string => typeof v === 'string')
    if (strings.length > 0) refinements[field] = strings
  }
  return refinements as Refinements<F>
}
