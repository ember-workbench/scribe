---
'@scribe-ts/local': patch
---

Fixes from a polish round.

- A filter on a list field passes when one item of the list passes. Before, a facet value of a list field found no document.
- A document with no value in a field is in no range. Before, it was in the range `lt`.
- On Orama, a searchable field that is null, a number or a list does not make each search fail, and the first document can have no vector.
- On Orama, a query with no word, for example `?!`, gives all documents, as on MiniSearch.
- A search of an index with the name `constructor` gives a `not-found` error.
