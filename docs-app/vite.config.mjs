import { defineConfig } from 'vite'
import { extensions, classicEmberSupport, ember } from '@embroider/vite'
import { babel } from '@rollup/plugin-babel'
import { kolay } from 'kolay/vite'

// Kolay's markdown plugin calls RegExp.escape, which Node has only from version 24. Scribe
// supports Node 22, so the guide adds it here and does not pin a Node version (a devEngines
// runtime made pnpm build native modules for that Node in the whole workspace).
// shortcut: escapes only the regex syntax characters; remove it when Node 22 is no longer supported.
RegExp.escape ??= text => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')

export default defineConfig({
  // The guide is served from ember-workbench.dev/scribe/guide/.
  base: process.env.SCRIBE_GUIDE ? '/scribe/guide/' : '/',
  plugins: [
    classicEmberSupport(),
    ember(),
    kolay({}),
    babel({ babelHelpers: 'runtime', extensions }),
  ],
  optimizeDeps: {
    // Kolay injects its virtual modules at runtime.
    exclude: ['kolay'],
    // With Kolay left out of pre-bundling, so are its dependencies, and the dev server sends them
    // to the browser as they are. Two in its markdown pipeline are CommonJS, which a browser can't
    // import: `debug` (micromark's development build imports it) and `extend` (from unified).
    include: [
      'kolay > remark-parse > mdast-util-from-markdown > micromark > debug',
      'kolay > unified > extend',
    ],
  },
})
