---
'@scribe-ts/palette': patch
'@scribe-ts/protocol': patch
'@scribe-ts/ember': patch
---

The long functions and the template of the palette are in smaller parts, and the header parsers of the
protocol too. The behavior does not change. The style of `<s.Results>` is a safe string, so Ember gives
no warning about it.
