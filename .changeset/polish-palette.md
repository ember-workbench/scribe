---
'@scribe-ts/palette': patch
---

Fixes from a polish round of the palette.

- The palette keeps the catalog of the server when the user types before the catalog arrives. Before, that open showed no server command.
- The active item stays on its item when the catalog or the hits of the Search section arrive. Before, Enter could choose an item that was not the active item on the screen.
- The options of a step go away with the step. The next step does not show them while it loads, and the command list shows no "Show more" after a step with pages.
- A run that ends after Escape does not change the palette: its error and its progress stay out of the palette.
- After the redo of a local command, the next undo gets the result of the redo. The redo gets a signal that is not aborted.
- `PaletteMachine` has `searching`: true while the Search section waits for its hits. `<CommandPalette>` then shows the spinner, and it does not show "No results".
- `<CommandPalette>` gives the focus back each time that it closes. Before, the focus went to the page after a command ran, after Enter on a hit, and after the key of a command. An element that a command gave the focus to keeps it. After "Show more", the input keeps the focus.
- Tab stays in the modal palette, and Escape works on each control of the dialog. Enter, Escape, Tab and the arrows do nothing while an input method composes text.
- `aria-expanded` of the input is `false` when the list has no item. A section whose id has a space gets a group with a name.
- A key in a field of a shadow root belongs to that field, as a key in each other field does.
- `comboOf` reads the digit of a chord with Shift and Ctrl or Meta from the code of the event, so a binding such as `Mod+Shift+7` matches. It gives an empty binding for a key event with no key.
- `UndoStack.push` keeps the local part and the server part of one input. `undo()` and `redo()` do nothing and give `false` while another call runs.
- `<Cheatsheet>` shows a command of a section that is not known, after the known sections, as the palette does.
- The standalone palette opens the URL of a hit only when the URL has the protocol of the index file, or `http:` or `https:`. A `javascript:` URL in the index runs no script. The palette loads the index again after a load that failed.
- `buildIndex` reads only the `id` attribute of a heading or a section, and no `data-id`. A character reference that is not a code point stays as text. Before, it stopped the build with a RangeError.
