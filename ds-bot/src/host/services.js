// Reading an injected service directly throws once the host that provided it is
// disposed; get() returns undefined instead. Work the host started (a model listing, a
// greeting waiting for its model) can still be running at that point, so it reads the
// service through here and stops quietly when the host is gone.
export function serviceOf(ctx, name) {
  try {
    const found = ctx.get?.(name)
    if (found !== undefined) return found
  } catch { /* a disposed context may refuse the lookup itself */ }
  try {
    return ctx[name]
  } catch {
    return undefined
  }
}

// DSH renamed page to events and removed the alias. Only fall back on
// absence: retrying a failed read could mask a real session or permission error.
function historyMethod(controller) {
  return typeof controller?.events === 'function' ? controller.events : controller?.page
}

export function canReadSessionEvents(controller) {
  return typeof historyMethod(controller) === 'function'
}

export async function readSessionEvents(controller, request, signal) {
  const read = historyMethod(controller)
  if (typeof read !== 'function') throw Object.assign(new Error('Session history is unavailable'), { code: 'bot/unavailable' })
  return read.call(controller, request, signal ?? new AbortController().signal)
}

const CORDIS_ROOT = Symbol.for('cordis.root')
const CORDIS_ORIGINAL = Symbol.for('cordis.original')

// In Cordis 4.2 (DSH 0.2.3+), the application root is exposed via the public symbol
// `Context.root` (`Symbol.for('cordis.root')`), while reading the legacy string property
// `ctx.root` throws `cannot get property "root" without inject` synchronously.
// Check the symbol key first (never hits the string-property inject guard), then fall
// back to guarded `ctx.root` for Cordis <= 4.1 hosts and synthetic test doubles.
export function rootOf(ctx) {
  if (ctx === null || typeof ctx !== 'object') return undefined
  try {
    const symRoot = ctx[CORDIS_ROOT]
    if (symRoot !== null && typeof symRoot === 'object') return symRoot
  } catch { /* fall through to legacy string lookup */ }
  try {
    const root = ctx.root
    return root !== null && typeof root === 'object' ? root : undefined
  } catch {
    return undefined
  }
}

// Cordis returns a fresh traceable Proxy on every read of a tracked Service,
// so keying a WeakMap by the raw proxy misses on the next read or plugin reload.
// Unwrapping via `Symbol.for('cordis.original')` yields the stable underlying
// service object without adding a runtime dependency on `@deepseek-ai/cordis`.
export function unwrapService(service) {
  if (service === null || typeof service !== 'object') return service
  try {
    return service[CORDIS_ORIGINAL] ?? service
  } catch {
    return service
  }
}

const sessionInboxFlushState = new WeakMap()

export function markSessionInboxDirty(session) {
  if (session === null || typeof session !== 'object') return false
  const key = unwrapService(session)
  let entry = sessionInboxFlushState.get(key)
  if (entry === undefined) {
    entry = { dirtyGen: 0, flushedGen: 0, inFlight: undefined }
    sessionInboxFlushState.set(key, entry)
  }
  entry.dirtyGen += 1
  return true
}

// Per-session durability barrier for in-memory inbox mutations (e.g., removing
// cancelled relays or tool-job notices, or `agent.cancel` clearing the inbox,
// before acknowledging stop). Tracks a monotonic dirty generation vs. durably
// flushed generation so overlapping stop calls join an in-flight flush and
// retries after a failed/false flush re-run `sessions.flush(session)` even
// though the item is already gone from memory.
export async function ensureSessionInboxFlushed(ctx, session, { markDirty = false, label = 'session inbox' } = {}) {
  if (session === null || typeof session !== 'object') return false
  const sessions = serviceOf(ctx, 'sessions')
  if (typeof sessions?.flush !== 'function') return false
  const key = unwrapService(session)
  let entry = sessionInboxFlushState.get(key)
  if (entry === undefined) {
    if (!markDirty) return false
    entry = { dirtyGen: 0, flushedGen: 0, inFlight: undefined }
    sessionInboxFlushState.set(key, entry)
  }
  if (markDirty) entry.dirtyGen += 1
  const neededGen = entry.dirtyGen
  while (entry.flushedGen < neededGen) {
    if (entry.inFlight !== undefined) {
      await entry.inFlight
      continue
    }
    const attemptGen = entry.dirtyGen
    let settled = false
    let run
    run = (async () => {
      try {
        const flushed = await sessions.flush(session)
        if (flushed === false) {
          throw new Error(`flushing ${label} failed`)
        }
        if (attemptGen > entry.flushedGen) entry.flushedGen = attemptGen
      } finally {
        settled = true
        if (run !== undefined && entry.inFlight === run) entry.inFlight = undefined
      }
    })()
    if (!settled) entry.inFlight = run
    await run
  }
  return true
}

// Cordis may replace an optional plugin in place. Re-read after the service
// transaction, coalescing removal/publication and ignoring queued work on exit.
// Keep each caller's idempotent attach and timer for older hosts without inject.
export function watchServices(rt, names, reconcile) {
  const { ctx } = rt
  if (typeof ctx?.inject !== 'function') return
  let queued = false
  let stopped = false
  const request = () => {
    if (stopped || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (stopped) return
      try { reconcile() } catch (error) { rt.warn?.('ds-bot: service rebind failed for %s: %s', names.join(', '), error?.code ?? 'unavailable') }
    })
  }
  ctx.effect?.(() => () => { stopped = true }, 'ds-bot: stop watching ' + names.join(', '))
  ctx.inject(names, scope => {
    request()
    scope?.effect?.(() => request, 'ds-bot: service removed')
  })
}

// Listeners can be attached before joined-prompt mounts. Never replace the
// disposal or task sets while requests are in flight.
export const joinedLateOf = rt => (rt.joinedLate ??= new Set())
export const joinedPromptTasksOf = rt => (rt.joinedPromptTasks ??= new Set())

// Legacy coordination can also be installed by itself. Prefer the adapter
// when both are present, independent of module installation order.
export function provideSessionEvidence(rt, reader, { fallback = false } = {}) {
  if (!fallback || rt.readSessionEvidence === undefined) rt.readSessionEvidence = reader
}

// Local, joined-node and steer cards share the same public endpoints. Install
// a stable dispatcher per operation; a later hook gets the preceding handler,
// not a mutable reference back to itself. A host may supply its own endpoints.
const cardRoutes = new WeakMap()
export function mountCardRoutes(rt, local = rt) {
  function mount(handler) {
    if (cardRoutes.has(handler)) return handler
    let current = handler
    function dispatch(...args) { return current.apply(this, args) }
    cardRoutes.set(dispatch, wrap => { current = wrap(current) })
    return dispatch
  }
  if (typeof local.approvalsView === 'function') rt.approvalsView = mount(local.approvalsView)
  if (typeof local.learningView === 'function') rt.learningView = mount(local.learningView)
  if (typeof local.answerView === 'function') rt.answerView = mount(local.answerView)
  if (typeof local.answerApproval === 'function') rt.answerApproval = mount(local.answerApproval)
  if (typeof local.answerQuestion === 'function') rt.answerQuestion = mount(local.answerQuestion)
  if (typeof local.learningEndpoint === 'function') rt.learningEndpoint = mount(local.learningEndpoint)
  if (typeof local.stopTask === 'function') rt.stopTask = mount(local.stopTask)
  if (typeof local.deliverToTask === 'function') rt.deliverToTask = mount(local.deliverToTask)
}

export function extendCardRoute(dispatch, wrap) {
  cardRoutes.get(dispatch)?.(wrap)
}

// DSH 0.4 reports every attempt, including success, through request-finish.
// Keep the host payload intact for the next listener, especially on retries.
export function onAgentRequestFailure(ctx, handler, options) {
  if (typeof ctx?.on !== 'function') return
  ctx.on('agent/request-error', handler, options)
  ctx.on('agent/request-finish', (payload, next) => {
    const { reason, config } = payload
    if (!reason?.failure || (reason.kind !== 'error' && reason.kind !== 'aborted')) return next()
    return handler({ ...payload, provider: config?.provider ?? payload.provider, failure: reason.failure }, next)
  }, options)
}

// DSH 0.4 projects can have several folders. Only the default environment's
// main directory is the starting folder; never pick an arbitrary resource.
export function workspaceDirectory(registry, workspace) {
  if (workspace?.defaultEnvironmentId !== undefined && typeof registry?.environments?.mainDirectory === 'function') {
    return registry.environments.mainDirectory(workspace.defaultEnvironmentId)
  }
  return workspace?.path
}
