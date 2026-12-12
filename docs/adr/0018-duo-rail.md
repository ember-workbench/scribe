# 0018: The palette on the iPhone Duo outer screen

## Status

Proposed (2026-12-12). It needs the shell rail of Joinery, which is not released yet: the
pull request joegaudet/ember-joinery#60 (`feat/joe/appshell-toolbar`).

## Context

- The iPhone Duo outer screen has a system rail at the right. Safari gives the rail as the
  safe area at the right (84px, and 0 at the left), in portrait and in landscape. Joinery
  finds the rail from these insets. WebKit gives no device check.
- Joinery#60 adds the rail to the Joinery shells:
  - `@ember-joinery/primitives/system-rail`: `systemRail(parent)` (a reactive `matches`) and
    `isRailInset(left, right)`.
  - `AppShell`, `WindowFrame` with `@fill`, `SplitView` and `Inspector` take
    `@toolbar` (`auto`, `on` or `off`). They yield `Toolbar` and `hasToolbar`. The outermost
    shell that asks for a rail renders it.
  - `<ShellToolbarItems>` puts the main actions of a page in the rail, each icon over its
    label. Without a rail, the items render in place.
  - `@ember-joinery/test-support`: `ShellToolbarHarness` and `setupSystemRail(hooks)`.
- The Scribe palette opens only with keys: `Mod+K`, and the key of each command.
  `@scribe-ts/palette` has no button. A phone with no keyboard cannot open it, unless the
  host writes its own button. The standalone build (`@scribe-ts/palette/standalone`) has a
  Search button in each `[data-scribe-palette]` element.
- On the Duo outer screen, the thumb is near the rail. The palette is the main action of
  many pages, so its button belongs in the rail.
- Scribe 1.1.0 depends on `@ember-joinery/ember` `^1.0.1`. The rail comes in a Joinery 2
  release (a minor after 2.2.0).

## Decision

- **A palette button.** `@scribe-ts/palette` exports `<PaletteTrigger @palette={{machine}} />`:
  a Joinery `Button` with the search icon, a label ("Commands"), the open key as `Kbd`,
  `aria-keyshortcuts` and `aria-haspopup="dialog"`. A tap does the same as `Mod+K`. The
  context is the context of the element that had the focus before the tap, not the button.
  The open is synchronous, so iOS shows the keyboard for the input.
- **The button in the Duo rail.** `<PaletteTrigger @rail={{true}} />` renders inside
  Joinery's `<ShellToolbarItems>`. With a rail, the button goes into the rail. Without a
  rail, it renders in place. The host puts it in any route, and the outermost shell owns the
  rail (Joinery rule).
- **The dialog keeps clear of the rail.** With a rail, the palette dialog ends at the left
  edge of the rail (`--shell-toolbar-width`, or `env(safe-area-inset-right)` with no shell).
  On the narrow outer screen, the dialog fills the screen to the left of the rail.
- **The standalone build.** A page with no Ember app has no Joinery shell. When
  `isRailInset()` is true, the standalone build also puts a fixed button at the top of the
  rail area, under the room for the system controls (13.5rem in portrait, 10.5rem in
  landscape: Joinery's `--shell-toolbar-inset-top`).
- **Tests first.** `PaletteTriggerHarness` in `@scribe-ts/test-support` extends
  `ScribeHarness`. Render tests use `setupSystemRail(hooks)`: with a rail, the button is in
  the `Toolbar` aside; without a rail, it is in place; a tap opens the palette; Escape gives
  the focus back to the button; in a right-to-left page the rail stays at the physical
  right. Jig stories: "Trigger" and "Trigger in the Duo rail" (with `@toolbar="on"`).
- **Joinery 2.** Scribe moves to the Joinery release that has the rail. The lockfile changes,
  so the maintainer makes this change (CLAUDE.md, shared files). If no public API of
  `@scribe-ts/palette` or `@scribe-ts/ember` changes, the release is a minor.

## Consequences

- The palette works on a phone with no keyboard, and on the Duo it opens from the rail.
- The guide dogfoods it (plan decision 29): the guide shell puts `<PaletteTrigger @rail>` in
  its rail, and the site lists "Opens from the iPhone Duo rail".
- No test runs on a real Duo. The tests force the rail with `setupSystemRail` and
  `@toolbar="on"`. Check the rail on a device before the release.
- The rail limits of Joinery apply. For example, a button in a hidden column of a compact
  `SplitView` still shows in the rail, so put `<PaletteTrigger @rail>` at the top level of
  the route.

## Open questions for the owner

1. "The side palette": this ADR reads it as the rail button that opens the usual palette.
   The other reading is a palette that opens as a side panel along the rail. Which one?
2. The label of the button: "Commands" or "Search"?
3. The Workbench sites (ember-workbench.dev) have their own palette, and on the sites with the
   standalone Scribe palette its button takes the place of the Scribe button. Which palette
   owns the rail on those sites?
