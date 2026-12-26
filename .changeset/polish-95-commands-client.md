---
'@scribe-ts/commands-client': patch
---

Fixes from a polish round.

- A 200 answer with no JSON gives a `CommandError` with the status. Before, it gave a `TypeError`.
- A `baseUrl` with no `/` at the start (`scribe`) does not repeat its path in each URL.
- `wait()` leaves no listener on the signal after each poll.
- `findEntry()` with no group and no sequence number gives null, and does not read the full history.
