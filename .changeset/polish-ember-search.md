---
'@scribe-ts/ember': patch
---

Fixes from a polish round of the search parts.

- A first refinement of a field that is not a facet of the index or of `facets` is now ignored. The keys of the `refine` query param are text of the user, and some providers write a field name into the filter text as it is.
- A facet with no list of values (`{ genre: undefined }`) does not make `query` or `serialize()` throw an error.
- A provider whose `search` throws before it gives a promise gives the `error` status. Before, the status stayed `loading`.
- `<s.Results>` does not give the "Binding style attributes" warning of Ember.
- `<s.Facets>` keeps its rows at a change, so the checkbox of a value that stays in its place keeps the focus.
- A click on the button of the current page in `<s.Pagination>` does nothing.
