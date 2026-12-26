// The standalone build (`pnpm build` runs it after Rollup): `dist/standalone/palette.js` and
// `palette.css` hold the palette, Ember, Joinery and MiniSearch, for a page with no Ember app.
// `dist/standalone/build-index.mjs` is the Node helper that writes the search index.
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { transformAsync } from '@babel/core'
import { buildMacros } from '@embroider/macros/babel'
import { defineConfig } from 'vite'

const require = createRequire(import.meta.url)
const emberSource = dirname(require.resolve('ember-source/package.json'))
const ember = join(emberSource, 'dist/prod/packages')
// The Ember and Glimmer modules that ember-source gives (its `renamed-modules`), and their files.
const renamed = require('ember-source/package.json')['ember-addon']['renamed-modules']
const emberModules = new Map(
  Object.values(renamed).map(path => {
    const file = path.replace(/^ember-source\//, '')
    return [file.replace(/\/index\.js$|\.js$/, ''), join(ember, file)]
  }),
)

const macros = buildMacros({ dir: import.meta.dirname })

/** Compiles the templates of the addons (`precompileTemplate`) and their macros, in Babel. */
const emberBabel = {
  name: 'scribe:ember-babel',
  async transform(code, id) {
    if (!/\.m?js$/.test(id) || !/precompileTemplate|@embroider\/macros/.test(code)) return null
    const result = await transformAsync(code, {
      filename: id,
      configFile: false,
      babelrc: false,
      sourceMaps: true,
      plugins: [
        [
          require.resolve('babel-plugin-ember-template-compilation'),
          {
            compilerPath: join(ember, 'ember-template-compiler/index.js'),
            targetFormat: 'wire',
          },
        ],
        ...macros.babelMacros,
      ],
    })
    return result && { code: result.code, map: result.map }
  },
}

/** Ember's own modules come from the ember-source build, as an Ember app gets them. */
const emberResolve = {
  name: 'scribe:ember-resolve',
  enforce: 'pre',
  resolveId: source => emberModules.get(source) ?? null,
}

/**
 * The Joinery tokens go on the shadow roots of the palette (`:host`), not on `:root`, so they do
 * not change the variables of the page. The page links the same style sheet (for the `@property`
 * rules), so the dark tokens go only on `.scribe-standalone.dark`, not on a `.dark` of the page.
 */
const scopeTokens = {
  name: 'scribe:scope-tokens',
  transform(code, id) {
    if (!/@ember-joinery\/ember\/dist\/(tokens|joinery)\.css$/.test(id)) return null
    return code.replace(/:root/g, ':host').replace(/^\.dark \{/m, '.scribe-standalone.dark {')
  },
}

/** The palette uses the MiniSearch engine of `@scribe-ts/local`, so Orama stays out of the bundle. */
const noOrama = {
  name: 'scribe:no-orama',
  enforce: 'pre',
  resolveId: source => (source === '@orama/orama' ? '\0no-orama' : null),
  load: id =>
    id === '\0no-orama'
      ? `export const create = () => { throw new Error('Scribe: the standalone palette has no Orama') }
         export const insertMultiple = create, search = create`
      : null,
}

/** The Joinery components that the palette renders. The CSS keeps only their rules. */
const JOINERY = /^jn-(alert|badge|button|kbd|progress|size|spinner)\b/

/** True when a style rule has a Joinery (`jn-`) or Formwright (`fw-`) class of another component. */
const otherComponent = selectors =>
  selectors.some(selector =>
    JSON.stringify(selector)
      .match(/"type":"class","name":"(jn|fw)-[\w-]+"/g)
      ?.some(found => !JOINERY.test(found.split('"name":"')[1])),
  )

export default defineConfig({
  plugins: [emberResolve, noOrama, emberBabel, scopeTokens],
  css: {
    transformer: 'lightningcss',
    // joinery.css has the rules of each Joinery component (about 470 kB). Keep the palette's.
    lightningcss: {
      visitor: { Rule: { style: rule => (otherComponent(rule.value.selectors) ? [] : undefined) } },
    },
  },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'dist/standalone',
    emptyOutDir: true,
    cssMinify: 'lightningcss',
    lib: {
      entry: { palette: 'dist/standalone.js', 'build-index': 'src/build-index.ts' },
      formats: ['es'],
      fileName: (_format, name) => (name === 'palette' ? 'palette.js' : 'build-index.mjs'),
      cssFileName: 'palette',
    },
    rolldownOptions: {
      // Lib mode keeps the white space of an ES build; a page loads this file as it is.
      output: { minify: true },
      // Joinery's package.json has no `sideEffects` field. Its modules only define components,
      // so the bundle keeps only the components that the palette imports.
      treeshake: {
        moduleSideEffects: id => !/@ember-joinery\/(ember|primitives)\/dist\/.*\.js$/.test(id),
      },
    },
  },
})
