import { PageNav } from 'kolay/components'
import { title } from '../titles.ts'
import GuidePalette from '../guide-palette.gts'
import WorkbenchFooter from '../components/workbench-footer.gts'

const LOGO = `${import.meta.env.BASE_URL}logo.svg`
const SITE = 'https://ember-workbench.dev/scribe/'

/** On phones the contents start collapsed, so the page is not pushed below the fold. */
const WIDE = typeof matchMedia === 'function' && matchMedia('(min-width: 861px)').matches

/** The guide's chrome: header, contents and footer. */
<template>
  <header class='guide-header'>
    <a class='guide-brand' href={{SITE}}>
      <img src={{LOGO}} alt='' width='26' height='26' />
      <strong>Scribe</strong>
      <span class='guide-tag'>Guide</span>
    </a>
    <nav aria-label='Site'>
      <GuidePalette />
      <a href={{SITE}}>Home</a>
      <a href='https://github.com/ember-workbench/scribe'>GitHub</a>
    </nav>
  </header>

  <div class='guide-layout'>
    <details class='guide-sidebar' open={{WIDE}}>
      <summary>Contents</summary>
      <PageNav aria-label='Guide'>
        <:page as |x|>
          <x.Link>{{title x.page.name}}</x.Link>
        </:page>
        <:collection as |x|>
          {{title x.collection.name}}
        </:collection>
      </PageNav>
    </details>

    <main class='guide-main'>
      {{outlet}}
    </main>
  </div>

  <WorkbenchFooter />
</template>
