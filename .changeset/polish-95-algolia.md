---
'@scribe-ts/algolia': patch
---

An answer with the status 200 and a body that is not JSON now gives a `SearchError` of the kind `engine`. Before, it gave a `TypeError`. When the signal aborts while the adapter reads the answer, the search rejects with the reason of the abort.
