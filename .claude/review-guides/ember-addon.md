---
name: ember-addon
paths:
  - 'packages/ember/src/**/*.gts'
  - 'packages/ember/src/**/*.ts'
  - 'packages/palette/src/**/*.gts'
  - 'packages/palette/src/**/*.ts'
---
# Review guide: Ember addon

## Args and derived state (Important)

The app owns an arg. A copy of state is correct only until its source changes.

Flag:
- An assignment to an arg, or a mutation of an object or an array that came in as an arg,
  where the component must call an action.
- A tracked property that copies an arg or other tracked state, where a getter is correct.
- A write to tracked state that the same render already read. Ember throws an error for it.

Do not flag:
- The internal state of a component that the app can control or leave alone, when the docs
  say which arg gives the first value.

## Cleanup (Important)

An addon runs in apps that its authors do not see. A listener that stays is a memory leak in
each of them.

Look for `addEventListener`, `setTimeout`, `setInterval`, `requestAnimationFrame`, an observer
and a subscription.

Flag:
- One of these in a modifier, a service, a helper or a component, with no removal when its
  owner is destroyed.
- Async work that sets state after the owner is destroyed.

Do not flag:
- A listener that `{{on}}` adds, or one with `once` or a `signal` that the cleanup aborts.

## Public API (Important)

A name that an app can import is a contract. A change to it breaks an app at its next update.

Flag:
- The removal or the rename of an export, an arg, a block param or a CSS hook, with no
  deprecation and no note of a breaking change.
- A component, a helper or a modifier that is public and has no signature, or that has `any`
  in its signature.
- A component with a root element and no `...attributes`.
- A new module that the `exports` of the package do not give, or a private module that they
  do give.

## The package and the app (Important)

The app builds the addon with its own versions and its own settings.

Flag:
- An import of a package that is not in `dependencies` or `peerDependencies`.
- The use of an Ember API that is newer than the lowest version that the package supports.
- A lookup of a component, a helper or a modifier by its name, where an import is correct.
- A change to global state when a module loads: a prototype, a global or a global style.

## Server rendering (Important)

A component also runs on a server that has no DOM. Modifiers do not run there.

Flag:
- The use of `window`, `document` or a storage API in the scope of a module, a constructor, a
  getter or a helper, with no check.
- An `id` that is random, so the server and the browser give different values.

Do not flag:
- The use of the DOM in a modifier or an event handler.

## Accessibility (Important)

A defect in a component of an addon is a defect in each app that uses it.

Flag:
- A click handler on an HTML element that is not interactive, with no role and no keyboard
  handler.
- A control with no accessible name, or with no way for the app to give one.
- A widget that does not have the keys and the ARIA states of its pattern in the ARIA
  Authoring Practices Guide.
- A dialog or a menu that does not move the focus in, or does not give it back.

## Output of data (Important)

Flag:
- `htmlSafe` or triple curlies on a value that an app gives, with no sanitizer and no note in
  the docs.
- A URL or a style from an arg that goes into the page with no check.

Do not flag:
- `htmlSafe` on a constant, or on numbers that the component calculates.

## Tests

Flag:
- New behaviour of a component, with no rendering test that checks it (Important).
- A keyboard action or a focus change with no test (Important).
- Cleanup with no test that destroys the component (Nit).
- A wait on a timer (Nit).

## Ethos (Nit)

- Data down, actions up.
- New code has no classic syntax: classic classes, mixins, observers, computed properties.
- Use a framework primitive before a library. Each dependency is also a dependency of the app.
- Give the app a block or an arg before a new option for one case.
