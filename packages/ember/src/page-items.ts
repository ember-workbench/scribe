/**
 * The page links of a pagination: each page when there are seven or fewer, or else the first
 * page, the last page and the pages next to the current page, with a gap between them.
 */
export function pageItems(page: number, count: number): (number | 'gap')[] {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i + 1)
  const shown = [1, page - 1, page, page + 1, count]
    .filter(n => n >= 1 && n <= count)
    .filter((n, i, all) => all.indexOf(n) === i)
  if (page <= 2) shown.splice(1, 0, ...[2, 3].filter(n => !shown.includes(n)))
  shown.sort((a, b) => a - b)
  return shown.flatMap((n, i) => (i > 0 && n - (shown[i - 1] ?? 0) > 1 ? ['gap' as const, n] : [n]))
}
