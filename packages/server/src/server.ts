import { catalogRoutes } from './catalog'
import type { ScribeServer, ScribeServerConfig } from './config'
import { notFound } from './errors'
import { historyRoutes } from './history'
import { checkHooks } from './hooks'
import { errorResponse } from './http'
import { runRoutes } from './runs'
import { searchResults, searchTokens } from './search-endpoint'
import type { Actor } from './types'
import { writeWrapper } from './writes'

export { errorResponse, replayResponse } from './http'
export type {
  JobMode,
  PendingWrite,
  ScribeServer,
  ScribeServerConfig,
  SearchIndexConfig,
} from './config'

/** Creates the framework-free command server (ADR 0011). The host adapters call its `fetch`. */
export function createServer(config: ScribeServerConfig): ScribeServer {
  checkHooks(config)
  const mount = (config.mount ?? '/scribe').replace(/\/$/, '')
  const { catalog, options } = catalogRoutes(config, mount)
  const { runCommand, poll } = runRoutes(config)
  const { history, undoOrRedo } = historyRoutes(config, mount)

  /** The routes. A handler gets the user, the request, the query string and the path match. */
  const routes: Route[] = [
    ['GET', /^\/commands$/, c => catalog(c.user, c.query)],
    ['GET', /^\/commands\/([^/]+)\/options$/, c => options(c.user, decoded(c.match), c.query)],
    ['POST', /^\/command-runs$/, c => runCommand(c.request, c.user)],
    ['GET', /^\/command-runs\/([^/]+)$/, c => poll(c.user, decoded(c.match))],
    ['GET', /^\/history-entries$/, c => history(c.user, c.query)],
    ['POST', /^\/(undos|redos)$/, c => undoOrRedo(c.user, c.request, c.match[1] === 'undos')],
    ['POST', /^\/search-results$/, c => searchResults(config, c.user, c.request)],
    ['POST', /^\/search-tokens$/, c => searchTokens(config, c.user, c.request)],
  ]

  return {
    config,
    fetch: request => handle(config, mount, routes, request),
    ...writeWrapper(config),
  }
}

/** What a route handler gets. */
interface RouteCall {
  user: Actor | null
  request: Request
  query: URLSearchParams
  match: RegExpExecArray
}

type Route = [method: string, pattern: RegExp, handler: (call: RouteCall) => Promise<Response>]

/** Answers a request: the response of its route, or the error response. */
async function handle(
  config: ScribeServerConfig,
  mount: string,
  routes: Route[],
  request: Request,
): Promise<Response> {
  try {
    return await dispatch(config, mount, routes, request)
  } catch (caught) {
    return errorResponse(caught)
  }
}

/** Finds the route of a request and calls its handler. */
async function dispatch(
  config: ScribeServerConfig,
  mount: string,
  routes: Route[],
  request: Request,
): Promise<Response> {
  const url = new URL(request.url)
  if (!url.pathname.startsWith(`${mount}/`)) throw notFound(url.pathname)
  const path = url.pathname.slice(mount.length)
  const method = request.method.toUpperCase()
  const user = await config.user(request)
  for (const [routeMethod, pattern, handler] of routes) {
    const match = routeMethod === method ? pattern.exec(path) : null
    if (match) return handler({ user, request, query: url.searchParams, match })
  }
  throw notFound(`${method} ${path}`)
}

/** The first capture of a route match, decoded. */
function decoded(match: RegExpExecArray): string {
  try {
    return decodeURIComponent(match[1] ?? '')
  } catch {
    throw notFound(match[0])
  }
}
