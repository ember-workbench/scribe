import Demo from 'test-app/demo/demo'

// `pnpm demo:build` sets VITE_SCRIBE_DEMO, and the app is then only the landing page demo.
const isDemo = import.meta.env['VITE_SCRIBE_DEMO'] === '1'
// The landing page is dark, so its demo has the dark colours of Joinery.
if (isDemo) document.documentElement.classList.add('dark')

<template>
  {{#if isDemo}}
    <Demo />
  {{else}}
    <main>
      <h1>Scribe test app</h1>
      {{outlet}}
    </main>
  {{/if}}
</template>
