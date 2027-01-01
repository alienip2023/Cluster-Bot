// Snapshot only facts the watcher is allowed to observe. Never serialize a
// conversation, task payload, failure text or local session id into a receipt.
import { createHash } from 'node:crypto'
import { isInviteRoute, isVisibleRoute } from './room-message.js'

const signals = {
  session: ['turn_done', 'idle', 'blocked', 'error', 'reply', 'part_switch'],
  room: ['message', 'member_done', 'goal_change', 'task_change'],
  work: ['completed', 'blocked', 'failed', 'stale'],
  watchdog: ['stalled'],
}
export const internalKinds = Object.keys(signals)
const digest = value => createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 32)
// A restarting host has no live turn marks. Retain the last observed edge
// until a turn arrives; unlike blocked or stale, these are not level signals.
const turnKeys = new Set(['turn_done', 'idle', 'reply', 'error', 'member_done'].map(digest))
export const missingTurnMark = item => !item.title && turnKeys.has(item.key)
const unavailable = () => new Error('Internal source unavailable or not permitted.')
const local = b => b && b.origin !== 'peer' && b.origin !== 'joined' && b.type !== 'remote-worker'
const hasWork = cfg => cfg.workId !== undefined || cfg.workRef !== undefined
const isMember = (rt, bot, id) => rt.roomOf(id)?.members?.includes(bot.id)
const cleanId = id => {
  if (typeof id !== 'string' || !id.trim() || id.length > 128 || /\p{Cc}/u.test(id)) throw unavailable()
  return id
}

function workOf(rt, cfg) {
  if (cfg.workRef !== undefined) return rt.coordDb?.getWorkByRef?.(String(cfg.workRef).replace(/^#/, ''))
  const id = cleanId(cfg.workId)
  const work = rt.coordDb?.getWork?.(id)
  if (work) return work
  // Independent workers need not have a coordination row.
  const owner = rt.botOf(cfg.botId)
  const task = owner?.tasks?.find(t => !t.hosted && t.id === id)
  if (task) return { ...task, botId: owner.id, workId: task.id }
}

export function internalSource(rt, bot, kind, cfg, remote) {
  const events = cfg.events ?? signals[kind]
  if (!Array.isArray(events) || !events.length || events.length > signals[kind].length ||
    !events.every(s => signals[kind].includes(s))) throw new Error('Invalid internal event filter.')
  const source = { kind, events: [...new Set(events)].sort() }
  if (remote) {
    if (kind === 'session' && !cfg.botId) return source
    if (kind === 'work' && !cfg.botId && /^[A-Za-z0-9_:.@-]{1,128}$/.test(cleanId(cfg.workId))) return { ...source, workId: cfg.workId }
    throw unavailable()
  }
  if (kind === 'room') return { ...source, roomId: cleanId(cfg.roomId) }
  const staleAfterSec = cfg.staleAfterSec ?? 900
  if (!Number.isInteger(staleAfterSec) || staleAfterSec < 60 || staleAfterSec > 86400) throw new Error('Invalid stall interval.')
  if (kind === 'work' || (kind === 'watchdog' && hasWork(cfg))) {
    if (cfg.workId !== undefined && cfg.workRef !== undefined) throw unavailable()
    const work = workOf(rt, { ...cfg, botId: cfg.botId ?? bot.id })
    if (!work || (cfg.botId && cfg.botId !== work.botId)) throw unavailable()
    return { ...source, workId: cleanId(work.workId), botId: cleanId(work.botId), staleAfterSec }
  }
  return { ...source, botId: cleanId(cfg.botId ?? bot.id), ...(kind === 'watchdog' ? { staleAfterSec } : {}) }
}

function access(rt, bot, s, serving) {
  if (s.kind === 'room') return !serving && isMember(rt, bot, s.roomId)
  const target = rt.botOf(s.botId)
  if (!local(target) || target.private || (target !== bot && (serving || !rt.isMain(bot.id)))) return false
  if (!s.workId) return true
  const w = workOf(rt, s)
  return w?.botId === target.id && !w.privacyScoped && w.visibility !== 'private' && !w.apiRunId &&
    (!w.roomId || (!serving && isMember(rt, bot, w.roomId)))
}

export function internalAllowed(rt, bot, s) {
  try { return access(rt, bot, s, false) } catch { return false }
}

const row = (key, value, title, detail) => ({ key: digest(key), version: digest(value), title, ...(detail ? { detail } : {}) })
const timedOut = (since, seconds) => Number.isFinite(since) && Date.now() - since >= seconds * 1000
const phase = status => {
  if (['done', 'completed'].includes(status)) return 'completed'
  if (['failed', 'stopped', 'cancelled'].includes(status)) return 'failed'
  if (['waiting', 'waiting_work', 'waiting_approval', 'paused', 'blocked', 'needs_verification'].includes(status)) return 'blocked'
  return ''
}

// Host-local edge markers. Missing markers after a cold start must not
// appear as a fresh reply. The durable version lives on each watch cursor.
export function internalTracker(rt) {
  const turns = new Map()
  function turn(sid, turn, { failed, replied, triggered }) {
    if (triggered || !Number.isInteger(turn)) return
    const member = rt.groupOwners?.get(sid)
    const id = member?.roomId ?? rt.selfOf(sid)
    if (!id || (!member && rt.chatOf(id) !== sid)) return
    const key = (member ? 'room:' : 'session:') + id
    const marks = turns.get(key) ?? {}
    const version = digest([sid, turn])
    if (member) marks.member_done = version
    else {
      marks.turn_done = marks.idle = version
      if (failed) marks.error = version
      if (replied) marks.reply = version
    }
    turns.set(key, marks)
  }

  function snapshot(bot, s, serving = false) {
    if (!access(rt, bot, s, serving)) throw unavailable()
    const items = []
    const add = (signal, value, key = signal, detail) => {
      if (s.events.includes(signal)) items.push(row(key, value, value == null ? '' : s.kind + '.' + signal, detail))
    }
    if (s.kind === 'room') {
      const room = rt.roomOf(s.roomId)
      const last = room.log?.findLast(line => line.kind === undefined && (isVisibleRoute(line.route) || isInviteRoute(line.route)))
      add('message', last?.seq)
      add('member_done', turns.get('room:' + room.id)?.member_done)
      add('goal_change', room.goal ? [room.goal.id, room.goal.status, room.goal.updatedAt, room.goal.title] : false)
      if (s.events.includes('task_change')) {
        const tasks = Object.values(room.tasks ?? {})
        if (tasks.length > 2000) throw unavailable()
        for (const task of tasks) {
          const detail = { roomId: room.id, taskId: task.id, botId: task.botId, status: task.status }
          add('task_change', [task.status, task.updatedAt, task.progress, task.result], 'task:' + task.id, detail)
        }
      }
    } else if (s.workId) {
      const w = workOf(rt, s)
      const state = phase(w.status)
      const last = w.updatedAt ?? w.startedAt ?? w.createdAt
      const stale = !state && w.status !== 'idle' && timedOut(last, s.staleAfterSec)
      if (s.kind === 'watchdog') add('stalled', stale ? last : null)
      else {
        for (const name of ['completed', 'failed', 'blocked']) add(name, name === state ? w.status : null)
        add('stale', stale ? last : null)
      }
    } else {
      const sid = rt.chatOf(s.botId)
      if (!sid) throw unavailable()
      if (s.kind === 'watchdog') {
        const live = rt.live?.get(sid)
        add('stalled', live?.turn !== undefined && timedOut(live.since, s.staleAfterSec) ? [sid, live.turn] : null)
      } else {
        const blocked = rt.botOf(s.botId).blocked
        add('part_switch', sid)
        add('blocked', blocked && !blocked.roomId ? [blocked.at, blocked.code] : null)
        const marks = turns.get('session:' + s.botId)
        for (const name of ['turn_done', 'idle', 'reply', 'error']) add(name, marks?.[name])
      }
    }
    return { items }
  }

  function serve(bot, params) {
    const { kind, workId } = params
    if (!['session', 'work'].includes(kind) || bot.private || (kind === 'work' && !workId)) throw unavailable()
    const s = internalSource(rt, bot, kind, kind === 'work' ? { workId, botId: bot.id } : {}, false)
    return snapshot(bot, s, true)
  }

  return { turn, snapshot, serve }
}

// Validate the result again at the owner. In particular a public probe
// response (arbitrary titles) cannot be interpreted as an internal signal.
export function internalResult(source, snapshot) {
  const keys = new Map(signals[source.kind].map(name => [digest(name), name]))
  if (snapshot?.items?.length !== keys.size) throw unavailable()
  const items = []
  for (const { key, version, title } of snapshot.items) {
    const signal = keys.get(key)
    if (!signal || !/^[a-f0-9]{32}$/.test(version) || (title !== '' && title !== source.kind + '.' + signal)) throw unavailable()
    keys.delete(key)
    if (source.events.includes(signal)) items.push({ key, version, title })
  }
  return { items }
}
