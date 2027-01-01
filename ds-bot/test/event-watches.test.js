import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { feedRows, publicSource, publicProbe, publicLookup } from '../src/host/event-probes.js'
import { eventRoutes, externalWatches } from '../src/host/event-watches.js'

const url = 'https://example.org/feed'
const opts = { kind: 'rss', config: { url }, intervalSec: 60 }
const rss = ids => ({ status: 200, text: '<rss><channel>' + ids.map(id =>
  '<item><guid>' + id + '</guid><title><![CDATA[Title ' + id + ']]></title><description>private</description></item>').join('') + '</channel></rss>' })
function setup(request, bot = { id: 'a' }) {
  const delivered = []
  const rt = {
    state: { bots: { a: bot } }, botOf: id => rt.state.bots[id],
    config: { events: { request } }, deliver: async msg => delivered.push(msg),
  }
  const saves = []
  const events = externalWatches(rt, () => !rt.locked, async () => saves.push(structuredClone(bot)))
  const tick = () => { bot.eventWatches[0].nextAt = 0; return events.tick() }
  return { bot, events, tick, rt, saves, delivered }
}

test('strict RSS/Atom identity and pinned public HTTPS only', async () => {
  const atom = feedRows('<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>abc</id><title>A &amp; B</title><link href="https://example.org/article"/></entry></feed>')
  assert.equal(atom[0].title, 'A & B')
  assert.equal(atom[0].key, feedRows(rss(['abc']).text)[0].key)
  assert.throws(() => feedRows('<!DOCTYPE rss><rss/>'), /DTD/)
  assert.throws(() => feedRows('<html/>'))
  for (const bad of ['file:///etc/hosts', 'https://127.1/', 'https://[::1]/', 'https://localhost', 'https://s.local', 'https://u:p@example.org', url + '?token=x', 'https://example.org:123/']) {
    assert.throws(() => publicSource('rss', { url: bad }))
  }
  await assert.rejects(publicLookup('example.org', {}, async () => [{ address: '8.8.8.8' }, { address: '::ffff:127.0.0.1' }]))
  await assert.rejects(publicProbe(publicSource('rss', { url }), undefined, async () => ({ status: 302, location: 'https://localhost' })))
  assert.throws(() => publicSource('http', { url, mode: 'change' }, true))
})

test('GitHub issues, PR state, reviews, checks and repo events only expose selected metadata', async () => {
  const source = publicSource('github', { repo: 'A/b', watch: ['issues', 'pr_state', 'events', 'pr_review', 'pr_ci'], prNumbers: [7] })
  const rows = await publicProbe(source, '"prior"', async (url, options) => {
    assert.equal(options.etag, undefined)
    assert.match(url, /^https:\/\/api\.github\.com\/repos\/a\/b\//)
    const value = url.includes('/issues?') ? [{ number: 5, title: 'issue', state: 'open', body: 'private' }, { number: 9, pull_request: {} }]
      : url.includes('/events?') ? [{ id: '1', type: 'PushEvent', actor: { login: 'abc' } }]
        : url.endsWith('/pulls/7') ? { number: 7, state: 'closed', merged_at: 'today', title: 'hello', head: { sha: 'f'.repeat(40) } }
          : url.includes('/check-runs?') ? { check_runs: [{ conclusion: 'success' }] }
            : url.endsWith('/status') ? { total_count: 0 } : [{ id: 1, state: 'APPROVED' }]
    return { status: 200, text: JSON.stringify(value) }
  })
  assert.deepEqual(rows.items.map(item => item.title), ['Issue #5 open: issue', 'PushEvent · abc', 'PR #7 merged: hello', 'PR #7 CI: success', 'PR #7 review: APPROVED'])
  assert.throws(() => publicSource('github', { repo: 'a/..' }))
  assert.throws(() => publicSource('github', { repo: 'a/b', watch: ['pr_ci'] }))
})

test('baseline, ETag, reordering, overlap, bounded retry and restart preserve one event id', async () => {
  let count = 0
  const { events, bot, tick, saves, rt } = setup(async (url, { etag }) => {
    if (count++) assert.equal(etag, '"tag"')
    if (count === 2) return { status: 304 }
    if (count === 3) throw new Error('private')
    return { ...rss(count === 1 ? [1, 2] : [3, 3, 2]), etag: '"tag"' }
  })
  const w = await events.create(bot, opts)
  assert.equal((await events.create(bot, opts)).id, w.id)
  await Promise.all([events.tick(), events.tick()])
  assert.equal(count, 1)
  const writes = saves.length
  await tick()
  assert.equal(saves.length, writes, '304 does not rewrite the team')
  await tick()
  const failed = events.list(bot, {})[0]
  assert.equal(failed.status, 'error')
  assert.ok(failed.nextAt > Date.now() + 100000)
  assert.doesNotMatch(JSON.stringify(failed), /private/)
  let id
  rt.deliver = async msg => { id = msg.exchangeId; throw new Error('lost receipt') }
  await tick()
  const stored = saves.at(-1)
  assert.equal(stored.eventWatches[0].pending.id, id)
  const next = setup(async () => rss([1, 3, 2]), stored)
  await next.tick()
  assert.equal(next.delivered[0].exchangeId, id)
  const event = await next.events.read(stored, id)
  assert.deepEqual(event.titles, ['Title 3'])
  assert.equal(event.untrusted, true)
  await next.tick()
  assert.equal(next.delivered.length, 1)
})

test('unwatch or read-only ownership change during a request makes a late response inert', async () => {
  const gate = Promise.withResolvers()
  const { events, rt, bot, delivered, tick } = setup(() => gate.promise)
  const w = await events.create(bot, opts)
  const pending = tick()
  await events.remove(bot, w.id)
  gate.resolve(rss([1]))
  await pending
  assert.equal(events.list(bot, {}).length, 0)
  await events.create(bot, opts)
  await tick()
  rt.config.events.request = async () => { rt.locked = true; return rss([2]) }
  await tick()
  assert.equal(delivered.length, 0)
  assert.equal(bot.eventWatches[0].pending, undefined)
})

test('context mode is silent, HTTP change fires for A → B → A, notify coalesces until read', async () => {
  let page = 'A'
  const { events, bot, delivered, tick } = setup(async () => ({ status: 200, text: page }))
  const watch = await events.create(bot, { kind: 'http', mode: 'context', config: { url, mode: 'change' } })
  await tick()
  page = 'B'
  await tick()
  page = 'A'
  await tick()
  assert.deepEqual(delivered.map(m => m.wake), [false, false])
  await events.remove(bot, watch.id)
  await events.create(bot, { kind: 'http', mode: 'notify', config: { url, mode: 'change' } })
  for (page of ['A', 'B', 'C']) await tick()
  assert.equal(delivered.length, 2)
  assert.equal(events.inbox().length, 1)
  await events.read(bot, events.inbox()[0].ref)
  assert.equal(events.inbox().length, 0)
})

test('a stale writer lease cannot commit a snapshot after lock reacquisition', async () => {
  const gate = Promise.withResolvers()
  const { events, bot, rt, saves } = setup(() => gate.promise)
  await events.create(bot, opts)
  let owner = 1
  rt.teamWriteLease = () => owner
  rt.assertTeamWriteLease = value => { if (value !== owner) throw new Error('lost lease') }
  const pending = events.tick()
  owner++
  gate.resolve(rss([1]))
  await pending
  assert.equal(saves.length, 1)
  assert.equal(bot.eventWatches[0].cursor, undefined)
})

test('busy foreground deliveries do not consume other Bots’ network capacity', async () => {
  let latest = 1
  const { events, bot, rt } = setup(async () => rss([latest]))
  for (let i = 0; i < 5; i++) await events.create(bot, { ...opts, config: { url: url + i } })
  await events.tick()
  await events.tick()
  const gate = Promise.withResolvers()
  let calls = 0
  rt.deliver = async () => { calls++; await gate.promise }
  latest++
  for (const w of bot.eventWatches) w.nextAt = 0
  const pending = events.tick()
  await new Promise(resolve => setImmediate(resolve))
  const later = events.tick()
  await new Promise(resolve => setImmediate(resolve))
  gate.resolve()
  await Promise.all([pending, later])
  assert.equal(calls, 5)
})

test('folder baselines and metadata diffs never treat partial scans as removals or follow links', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'watch-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const workspace = join(dir, 'work')
  const sub = join(workspace, 'sub')
  await mkdir(sub, { recursive: true })
  await writeFile(join(dir, 'outside.md'), 'outside')
  await symlink(dir, join(workspace, 'link'), 'dir')
  await symlink(join(dir, 'outside.md'), join(sub, 'file.md'))
  await writeFile(join(sub, 'a.md'), 'initial')
  const { events, bot, rt, tick } = setup(null, { id: 'a', workDir: workspace })
  rt.guarded = rt.privateClash = async () => false
  const args = { kind: 'folder', mode: 'notify', config: { path: '.', extensions: ['md'], maxFiles: 2 } }
  for (const path of ['../', dir, '.git', 'link']) await assert.rejects(events.create(bot, { ...args, config: { path } }), /directory/)
  await assert.rejects(events.create(bot, { ...args, bot: 'n1' }), /public/)
  await events.create(bot, args)
  await tick()
  assert.equal(events.center().events.length, 0)
  assert.equal(bot.eventWatches[0].cursor.length, 1)
  for (const file of ['.hidden.md', 'b.txt', 'c.MD', 'd.md']) await writeFile(join(sub, file), 'no contents')
  await tick()
  assert.equal(events.list(bot, {})[0].status, 'error')
  assert.equal(bot.eventWatches[0].cursor.length, 1)
  await rm(join(sub, 'd.md'))
  await writeFile(join(sub, 'a.md'), 'more than initial')
  await tick()
  const first = events.inbox()[0].ref
  assert.deepEqual((await events.read(bot, first, false)).titles.sort(), ['Added: ' + join('sub', 'c.MD'), 'Modified: ' + join('sub', 'a.md')])
  assert.doesNotMatch(JSON.stringify(bot), /no contents|more than initial|outside\.md/)
  await rm(join(sub, 'a.md'))
  await tick()
  await tick()
  assert.equal(events.center().events.length, 2)
  assert.deepEqual((await events.read(bot, events.inbox()[0].ref)).titles, ['Deleted: ' + join('sub', 'a.md')])
  rt.privateClash = async () => true
  await assert.rejects(events.read(bot, first), /unavailable/)
  rt.privateClash = async () => false
  bot.workDir = dir
  await tick()
  assert.equal(events.center().events.length, 0)
  assert.equal(events.list(bot, {})[0].status, 'error')
})

test('private GitHub never uses public transport, crosses nodes, or returns details after revocation', async () => {
  let calls = 0
  let leaked = false
  const { events, rt, bot, tick } = setup(() => { leaked = true })
  const args = { kind: 'github', mode: 'notify', config: { repo: 'org/project', private: true } }
  await assert.rejects(events.create(bot, args), /unavailable/)
  rt.githubWatch = {
    available: id => id === 'a',
    request: async (id, url) => {
      assert.equal(id, 'a')
      assert.match(url, /^https:\/\/api.github.com\/repos\/org\/project\/issues/)
      return { status: 200, text: JSON.stringify([{ number: ++calls, state: 'open', title: 'Local only' }]) }
    },
  }
  await assert.rejects(events.create(bot, { ...args, bot: 'remote' }), /public/)
  await assert.rejects(events.create(bot, { ...args, config: { ...args.config, tokenSecret: 'other' } }))
  await assert.rejects(events.receive(bot, { kind: 'github', ...args.config }), /public/)
  await events.create(bot, args)
  await tick()
  await tick()
  const id = events.inbox()[0].ref
  assert.match((await events.read(bot, id, false)).titles[0], /Local only/)
  assert.doesNotMatch(JSON.stringify(events.center()), /org\/project|Local only/)
  rt.state.connectors = { github: { offFor: ['a'] } }
  await tick()
  await assert.rejects(events.read(bot, id), /unavailable/)
  assert.equal(events.inbox().length, 0)
  assert.equal(events.center().events.length, 0)
  assert.equal(calls, 2)
  assert.equal(leaked, false)
})

test('manual check shares scheduler exclusion; pause/resume fences late reads and keeps the original cursor', async () => {
  let resolve
  const { events, bot } = setup(() => new Promise(done => { resolve = done }))
  const { id } = await events.create(bot, opts)
  const pending = events.check(bot, id)
  await assert.rejects(events.check(bot, id), /busy/)
  await events.tick()
  await events.update(bot, { id, paused: true })
  await assert.rejects(events.check(bot, id), /unavailable/)
  await events.update(bot, { id, paused: false })
  resolve(rss([1]))
  await pending
  assert.equal(events.list(bot, {})[0].ready, false)
  const next = events.check(bot, id)
  resolve(rss([2]))
  await next
  assert.equal(events.list(bot, {})[0].ready, true)
  for (const route of Object.values(eventRoutes({}))) await assert.rejects(route.handler({ remote: true }), { code: 'bot/refused' })
})

test('internal edges: room membership, metadata-only transitions, busy delivery and restart', async () => {
  const { events, rt, bot, saves } = setup()
  const task = { id: 't1', botId: 'b', status: 'active', progress: 'private' }
  const room = { id: 'r', members: ['a'], log: [{ seq: 1, text: 'private' }], tasks: { t1: task } }
  rt.roomOf = id => id === 'r' ? room : undefined
  rt.groupOwners = new Map([['member', { roomId: 'r', botId: 'b' }]])
  const args = { kind: 'room', config: { roomId: 'r' } }
  await assert.rejects(events.create(bot, { ...args, config: { roomId: 'other' } }))
  await events.create(bot, args)
  await events.tick()
  assert.equal(events.center().events.length, 0)
  const gate = Promise.withResolvers()
  rt.deliver = async () => gate.promise
  room.log.push({ seq: 2, text: 'private', route: { kind: 'invite' } })
  task.status = 'review'
  room.goal = { status: 'running', title: 'private' }
  events.turn('member', 1, {})
  await new Promise(setImmediate)
  const w = bot.eventWatches[0]
  assert.deepEqual(w.pending.titles, ['room.message', 'room.member_done', 'room.goal_change', 'room.task_change'])
  assert.equal(w.pending.tasks[0].prevStatus, 'active')
  assert.doesNotMatch(JSON.stringify(w), /private/)
  task.status = 'done'
  events.changed()
  await new Promise(setImmediate)
  const queued = w.queue[0].id
  gate.resolve()
  await new Promise(setImmediate)
  assert.equal(w.pending.id, queued)
  const restored = setup(null, saves.at(-1))
  restored.rt.roomOf = rt.roomOf
  await restored.events.tick()
  assert.deepEqual(restored.delivered.map(m => m.exchangeId), [queued])
  assert.equal((await restored.events.read(restored.bot, queued)).tasks[0].status, 'done')
  room.members = []
  await assert.rejects(restored.events.read(restored.bot, queued), /unavailable/)
  assert.deepEqual(restored.events.center().events, [])
})

test('session filters suppress watch-caused turns and check privacy on every read', async () => {
  const { events, rt, bot, delivered } = setup()
  rt.state.bots.b = { id: 'b' }
  rt.isMain = () => false
  rt.chatOf = rt.selfOf = id => id
  const args = { kind: 'session', config: { botId: 'b', events: ['reply', 'error'] } }
  await assert.rejects(events.create(bot, args))
  rt.isMain = () => true
  await events.create(bot, args)
  events.turn('b', 1, { replied: true, triggered: true })
  await new Promise(setImmediate)
  assert.equal(delivered.length, 0)
  events.turn('b', 2, { replied: true })
  await new Promise(setImmediate)
  events.turn('b', 2, { replied: true })
  await new Promise(setImmediate)
  assert.equal(delivered.length, 1)
  assert.deepEqual((await events.read(bot, delivered[0].exchangeId)).titles, ['session.reply'])
  rt.state.bots.b.private = true
  events.turn('b', 3, { failed: true })
  await new Promise(setImmediate)
  assert.equal(delivered.length, 1)
  await assert.rejects(events.read(bot, delivered[0].exchangeId), /unavailable/)
})

test('cold reconciliation retains the last session edge without repeating a restored turn', async () => {
  const live = setup()
  live.rt.chatOf = live.rt.selfOf = id => id
  await live.events.create(live.bot, { kind: 'session', config: {} })
  live.events.turn('a', 7, { replied: true })
  await new Promise(setImmediate)
  assert.equal(live.delivered.length, 1)
  const cold = setup(null, live.saves.at(-1))
  cold.rt.chatOf = cold.rt.selfOf = id => id
  await cold.tick()
  cold.events.turn('a', 7, { replied: true })
  await new Promise(setImmediate)
  assert.equal(cold.delivered.length, 0)
  cold.events.turn('a', 8, { replied: true })
  await new Promise(setImmediate)
  assert.equal(cold.delivered.length, 1)
})

test('work references pin the id; a missing or private row never becomes a completion; watchdog fires once', async () => {
  const { events, bot, rt, tick, delivered } = setup()
  let row = { workId: 'work1', botId: 'a', status: 'running', updatedAt: Date.now() }
  rt.coordDb = { getWorkByRef: ref => ref === '12' ? row : null, getWork: id => id === 'work1' ? row : undefined }
  const args = { kind: 'work', config: { workRef: '#12', staleAfterSec: 60 } }
  await events.create(bot, args)
  row.status = 'waiting'
  await tick()
  assert.deepEqual((await events.read(bot, delivered[0].exchangeId)).titles, ['work.blocked'])
  row = undefined
  await tick()
  assert.equal(delivered.length, 1)
  row = { workId: 'work1', botId: 'a', status: 'done', privacyScoped: true }
  await tick()
  assert.equal(delivered.length, 1)
  row.privacyScoped = false
  await tick()
  assert.deepEqual((await events.read(bot, delivered[1].exchangeId)).titles, ['work.completed'])
  row.status = 'running'
  row.updatedAt = Date.now()
  const wd = await events.create(bot, { ...args, kind: 'watchdog' })
  row.updatedAt -= 61000
  await events.check(bot, wd.id)
  await events.check(bot, wd.id)
  assert.equal(delivered.length, 3)
  assert.deepEqual((await events.read(bot, delivered[2].exchangeId)).titles, ['watchdog.stalled'])
})

test('sliding limits survive a cold restart; manual replay cannot bypass the window or repeat a receipt', async () => {
  let seq = 0
  const { bot, events, saves, tick, delivered } = setup(async () => rss([++seq]))
  const { id } = await events.create(bot, { ...opts, maxPerHour: 1 })
  await tick()
  await tick()
  await tick()
  const paused = events.list(bot, {})[0]
  assert.equal(paused.pauseReason, 'rate_limit')
  assert.equal(delivered.length, 1)
  const retry = setup(null, saves.at(-1))
  const args = { id, eventId: paused.pendingId }
  await assert.rejects(retry.events.update(retry.bot, args, true), /limit/)
  await assert.rejects(retry.events.update(retry.bot, { id, paused: false }), /Replay/)
  retry.bot.eventWatches[0].hits[0] -= 3600001
  await retry.events.update(retry.bot, args, true)
  await retry.events.tick()
  await assert.rejects(retry.events.update(retry.bot, args, true))
  assert.deepEqual(retry.delivered.map(m => m.exchangeId), [paused.pendingId])
})

test('delivery backoff exhausts into a replayable paused receipt, charged only once', async () => {
  let n = 0
  const { events, bot, rt, tick, saves } = setup(async () => rss([++n]))
  const { id } = await events.create(bot, { ...opts, maxPerHour: 1, once: true })
  const attempts = []
  rt.deliver = async m => { attempts.push(m.exchangeId); throw new Error('interrupted') }
  await tick()
  for (let i = 0; i < 5; i++) { await tick(); await events.tick() }
  assert.equal(attempts.length, 5)
  assert.equal(new Set(attempts).size, 1)
  assert.equal(bot.eventWatches[0].pauseReason, 'delivery_failed')
  assert.equal(n, 2)
  const next = setup(null, saves.at(-1))
  await next.events.update(next.bot, { id, eventId: attempts[0] }, true)
  await next.events.tick()
  assert.deepEqual(next.delivered.map(m => m.exchangeId), [attempts[0]])
  assert.equal(next.bot.eventWatches[0].completed, true)
  assert.equal(next.bot.eventWatches[0].hits.length, 1)
})
