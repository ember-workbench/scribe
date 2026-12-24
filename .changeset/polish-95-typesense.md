---
'@scribe-ts/typesense': patch
---

A filter on a text value with a backtick now gives a `SearchError` of the kind `bad-query`. Before, the backtick ended the quoted text, and the rest of the value was filter syntax. When the signal aborts while the adapter reads the answer, the search rejects with the reason of the abort.
