// Both plugins together: a node's running background tasks go through the REAL AC roster path
// (bindRosterReport → hub registry ingest, with its field whitelist) and land on the hub's shadow
// row through the REAL ds-bot applyRosterReport. Needs the AC repo: REMOTE_AGENT_REPO, or a
// sibling `dsh-ai-cluster`; skipped (with a message) when it is not there.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { applyRosterReport, reportableBots } from '../src/host/roster-join.js'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const candidates = [process.env.REMOTE_AGENT_REPO, resolve(PLUGIN, '../../dsh-ai-cluster'), resolve(PLUGIN, '../../../Projects/dsh-ai-cluster')]
  .filter(item => typeof item === 'string' && item.trim() !== '').map(item => resolve(item))
const repo = candidates.find(dir => existsSync(join(dir, 'lib/roster-report.js')))
const skip = repo === undefined ? 'AC repo not found (set REMOTE_AGENT_REPO)' : false

const STARTED = Date.now() - 60_000   // a believable time: the hub replaces an absurd one (a skewed node clock)
const load = async (file) => import(pathToFileURL(join(repo, 'lib', file)).href)

function hubRegistry(withIngest, nodeId) {
  const listeners = {}
  class Core {
    constructor() { this.nodes = new Map([[nodeId, { nodeId, lastSeen: 0, online: true }]]); this.tasks = new Map() }
    log() {}
    send() {}
    on(name, fn) { (listeners[name] ??= []).push(fn); return () => {} }
    emit(name, payload) { for (const fn of listeners[name] ?? []) fn(payload) }
  }
  return new (withIngest(Core))()
}

test('running tasks of a node Bot reach the hub row through the real AC roster path', { skip }, async () => {
  const { bindRosterReport } = await load('roster-report.js')
  const { withIngest } = await load('hub/registry-ingest.js')
  const registry = hubRegistry(withIngest, 'n1')
  const hubState = { bots: {}, mainBotIds: [] }
  registry.on('roster', report => applyRosterReport(hubState, report))

  // the node side: ds-bot reports its Bots with their task view, AC frames and sends it
  const nodeBots = { k1: { id: 'k1', name: 'Worker', role: 'dev' }, k2: { id: 'k2', name: 'Idle', role: '' } }
  nodeBots.k1.eventWatches = [{ source: { path: 'private-path' } }, { paused: true }, { failures: 2 }, { completed: true }]
  const views = {
    k1: [
      { id: 'task-1', title: 'Build the site', status: 'running', startedAt: STARTED, sessionId: 'session-secret' },
      { id: 'task-2', title: 'Old', status: 'completed', startedAt: 1, endedAt: 2 },
    ],
    k2: [],
  }
  const sent = []
  const report = bindRosterReport({ set() {} }, { send: (type, data) => { sent.push({ type, data }); return true }, nodeId: 'n1', hostname: 'h' })
  assert.equal(report({ bots: reportableBots(nodeBots, bot => views[bot.id]) }), true)
  assert.equal(JSON.stringify(sent[0].data).includes('session-secret'), false, 'no session id leaves the node')
  assert.doesNotMatch(JSON.stringify(sent[0].data), /private-path|eventWatches/)
  registry.handleFrameFor('n1', { t: sent[0].type, d: sent[0].data })

  const rows = Object.values(hubState.bots)
  const busy = rows.find(row => row.worker.remoteBotId === 'k1')
  const idle = rows.find(row => row.worker.remoteBotId === 'k2')
  assert.deepEqual(busy.nodeTasks, [{ id: 'task-1', title: 'Build the site', status: 'running', startedAt: STARTED }])
  assert.deepEqual(idle.nodeTasks ?? [], [])
  assert.deepEqual(busy.nodeWatchCounts, { active: 1, paused: 1, error: 1 })

  // the task ends: the next report clears it
  views.k1 = []
  delete nodeBots.k1.eventWatches
  assert.equal(report({ bots: reportableBots(nodeBots, bot => views[bot.id]) }), true)
  registry.handleFrameFor('n1', { t: sent.at(-1).type, d: sent.at(-1).data })
  assert.deepEqual(Object.values(hubState.bots).find(row => row.worker.remoteBotId === 'k1').nodeTasks, [])
  assert.equal(busy.nodeWatchCounts, undefined)
})

test('a node card reaches the hub through the real AC roster path and its answer comes back through the real bot/action handler', { skip }, async () => {
  const { bindRosterReport } = await load('roster-report.js')
  const { withIngest } = await load('hub/registry-ingest.js')
  const { handleBotActionFrame } = await load('bot-action.js')
  const { HUB_TO_NODE } = await load('protocol.js')
  const { nodeCardsOf, createBotActionReceiver, installHub, sendBotAction } = await import('../src/host/node-cards.js')

  // ── the hub: the real AC ingest, its registry is what ds-bot sends bot/action through
  const outbound = []
  const listeners = {}
  class Core {
    constructor() { this.nodes = new Map([['n1', { nodeId: 'n1', lastSeen: 0, online: true }]]); this.tasks = new Map() }
    log() {}
    send(nodeId, type, payload) { outbound.push({ nodeId, type, payload }); return true }
    on(name, fn) { (listeners[name] ??= []).push(fn) }
    off(name, fn) { listeners[name] = (listeners[name] ?? []).filter(item => item !== fn) }
    emit(name, payload) { for (const fn of [...(listeners[name] ?? [])]) fn(payload) }
  }
  const registry = new (withIngest(Core))()
  const hubState = { bots: {}, mainBotIds: [] }
  registry.on('roster', report => applyRosterReport(hubState, report))
  const hubRt = {
    ctx: { get: name => (name === 'remote-agent:registry' ? registry : undefined) },
    state: hubState, botOf: id => hubState.bots[id], chatOf: id => hubState.bots[id]?.sessionId ?? id, save: async () => {},
    approvalsView: () => [], learningView: () => ({}),
  }
  installHub(hubRt)

  // ── the node: a local Bot with an ask_user question open, ds-bot's receiver behind AC's handler
  const answered = []
  const nodeRt = {
    state: { bots: { k1: { id: 'k1', name: 'Worker', role: 'dev' } }, questions: { 'chat-k1': { id: 'q9', question: 'Ship it?', options: [{ label: 'yes' }, { label: 'no' }], allowCustom: true, askedAt: 4 } } },
    botOf: id => nodeRt.state.bots[id], chatOf: id => `chat-${id}`,
    approvalsView: () => [], learningView: () => ({}),
    answerQuestion: async (...args) => { answered.push(args); delete nodeRt.state.questions['chat-k1'] },
  }
  const receiver = createBotActionReceiver(nodeRt)
  const nodeCtx = { get: name => (name === 'remote-agent:bot-action' ? receiver : undefined) }
  const sent = []
  const report = bindRosterReport({ set() {} }, { send: (type, data) => { sent.push({ type, data }); return true }, nodeId: 'n1', hostname: 'h' })

  assert.equal(report({ bots: reportableBots(nodeRt.state.bots, () => [], bot => nodeCardsOf(nodeRt, bot)) }), true)
  registry.handleFrameFor('n1', { t: sent[0].type, d: sent[0].data })
  const shadow = Object.values(hubState.bots)[0]
  shadow.sessionId = 'mirror-k1'
  assert.deepEqual(shadow.nodeCards.map(card => [card.id, card.kind, card.input]), [['question:q9', 'question', true]], 'the card crossed AC\'s whitelist')
  assert.equal(hubRt.nodeQuestionsView()['mirror-k1'].question, 'Ship it?')

  // the user answers on the hub; the frame goes through AC's real node handler; its result comes back
  const pending = sendBotAction(hubRt, shadow, 'card-answer', { cardId: 'question:q9', choice: '0' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(outbound[0].type, HUB_TO_NODE.BOT_ACTION)
  const results = []
  await handleBotActionFrame({
    frame: { id: 'f1' }, data: outbound[0].payload, ctx: nodeCtx,
    send: (type, payload) => { results.push({ type, payload }); registry.handleFrameFor('n1', { t: type, d: payload }) }, sendError() {},
  })
  const result = await pending
  assert.equal(result.ok, true)
  assert.deepEqual(answered, [['chat-k1', 'q9', { selected: ['yes'] }]], 'the node applied the answer to its own question')

  // the next report no longer carries it
  assert.equal(report({ bots: reportableBots(nodeRt.state.bots, () => [], bot => nodeCardsOf(nodeRt, bot)) }), true)
  registry.handleFrameFor('n1', { t: sent.at(-1).type, d: sent.at(-1).data })
  assert.deepEqual(Object.values(hubState.bots)[0].nodeCards, [])
})

test('a steer to a node Bot crosses AC with its mode and reaches the node receiver', { skip }, async () => {
  const { handleBotTurnFrame } = await load('bot-turn.js')
  const seen = []
  const ctx = { get: name => (name === 'remote-agent:bot-turn' ? async turn => { seen.push(turn); return { ok: true, text: 'noted' } } : undefined) }
  const frames = []
  // what the hub's prepareRemote puts on the wire for a steer
  const wire = { nodeId: 'n1', remoteBotId: 'k1', exchangeId: 'ex-1', text: 'change the plan', mode: 'steer' }
  await handleBotTurnFrame({ frame: { id: 'f1' }, data: wire, ctx, send: (type, data) => { frames.push({ type, data }); return true }, sendError() {}, engine: {}, turnSeq: { next: () => 1 } })
  assert.equal(seen[0].mode, 'steer')
  assert.equal(frames[0].data.exchangeId, 'ex-1')
})

async function routerCluster() {
  const { EventEmitter } = await import('node:events')
  const { install } = await import('../src/host/worker-sessions.js')
  const { createBotActionReceiver } = await import('../src/host/node-cards.js')
  const { handleBotActionFrame } = await load('bot-action.js')
  const { withIngest } = await load('hub/registry-ingest.js')
  const { nodeCaps } = await load('protocol.js')
  const nodes = new Map()
  const sent = []
  class Core extends EventEmitter {
    nodes = new Map()
    tasks = new Map()
    getNode(id) { return this.nodes.get(id) }
    log() {}
    send(id, type, data) {
      assert.equal(type, 'bot/action')
      sent.push({ id, data })
      const receiver = nodes.get(id).receiver
      void handleBotActionFrame({
        frame: { id: data.requestId }, data, ctx: { get: () => receiver },
        send: (t, d) => this.handleFrameFor(id, { t, d }), sendError: assert.fail,
      })
      return true
    }
  }
  const registry = new (withIngest(Core))()
  function runtime(id) {
    const bot = { id, name: id, tasks: [] }
    const messages = []
    const rt = {
      ctx: { get: () => registry, effect() {} }, teamTools: [], state: { bots: { [id]: bot } },
      load: async () => {}, save: async () => {}, chatOf: id => id, selfOf: id => id,
      isMain: id => id === 'router', botOf: id => rt.state.bots[id], findBot: id => rt.state.bots[id],
      chatOwners: new Map(), taskOwners: new Map(), pastOwners: new Map(),
      async openTaskPart(owner, sid, task, options) {
        assert.equal(options.fork, false)
        task.sessionId = 'local-' + task.id
        owner.tasks.push(task)
        rt.taskOwners.set(task.sessionId, { taskId: task.id })
        return { task }
      },
      deliver: async args => { messages.push(args) },
      resolveAgent: async () => ({ cancel() {} }),
      queryDeliveryStatus: async () => ({ status: 'completed', assistantText: 'verified' }),
    }
    install(rt)
    return { rt, bot, messages, receiver: createBotActionReceiver(rt) }
  }
  const hub = runtime('router')
  const run = async (name, args) => JSON.parse(await hub.rt.teamTools.find(t => t.name === name).execute(args, { agent: { id: 'router' } }))
  for (const id of ['east', 'west', 'old']) {
    registry.nodes.set(id, { nodeId: id, online: true, hello: { caps: id === 'old' ? ['bot-action/1'] : nodeCaps([]) } })
    nodes.set(id, runtime('same-id'))
    hub.rt.state.bots[id] = { id, origin: 'joined', worker: { home: 'remote', nodeId: id, remoteBotId: 'same-id', online: true } }
  }
  return { hub, registry, nodes, sent, run }
}

test('worker router pins each session to its node, survives disconnect, and reports once through AC', { skip }, async () => {
  const { hub, registry, nodes, sent, run } = await routerCluster()
  const launch = bot => run('worker_start', { bot, title: 'verify', goal: 'run checks' })
  await assert.rejects(launch('old'), /Update AI Cluster/)
  assert.equal(sent.length, 0)
  const [east, west] = await run('worker_batch', { tasks: ['east', 'west'].map(bot => ({ bot, title: 'verify', goal: 'run checks' })) })
  assert.equal(east.status, 'running')
  assert.equal(hub.messages.length, 0, 'acceptance is not a report')
  assert.equal(hub.bot.tasks.length, 0, 'no mirror executes')
  assert.equal(nodes.get('east').bot.tasks[0].id, east.worker_id)
  assert.equal(nodes.get('west').bot.tasks[0].id, west.worker_id)
  await nodes.get('east').receiver(sent.find(x => x.id === 'east').data)
  assert.equal(nodes.get('east').messages.length, 1, 'same worker id cannot launch twice')
  assert.equal((await run('worker_send', { ...east, expected_revision: 1, message: 'include tests' })).revision, 2)
  assert.equal(nodes.get('east').messages.length, 2)
  await assert.rejects(run('worker_send', { ...east, expected_revision: 1, message: 'stale' }), /revision changed/)
  assert.equal((await run('worker_stop', west)).status, 'stopped')
  const eastBot = hub.rt.state.bots.east
  eastBot.worker.online = false
  await assert.rejects(run('worker_stop', east), /unavailable/)
  nodes.get('east').rt.workerSessions.tick()
  hub.rt.workerSessions.tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(nodes.get('east').messages.length, 2, 'no second wake on execution node')
  assert.equal(hub.messages.length, 1, 'only the stopped west worker has reported')
  await run('watch', { worker_id: east.worker_id, kind: 'watchdog', staleAfterSec: 60 })
  hub.bot.remoteWorkers.find(t => t.id === east.worker_id).deadline = Date.now() - 1
  hub.rt.workerSessions.tick()
  await new Promise(resolve => setImmediate(resolve))
  const check = await run('worker_inspect', east)
  assert.equal((await run('read_event', { id: check.event_id })).kind, 'watchdog')
  const reports = hub.rt.workerSessions.events.center().events
  assert.equal(reports.find(e => e.id === check.event_id).node, 'east')
  assert.deepEqual(nodes.get('east').rt.workerSessions.events.center().events, [])
  assert.equal(check.status, 'running', 'disconnection never implies completion')
  hub.rt.workerSessions.tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(hub.messages.length, 2, 'one check-in only')
  eastBot.worker.online = true
  eastBot.worker.nodeId = 'west'
  await assert.rejects(run('worker_stop', east), /changed/)
  eastBot.worker.nodeId = 'east'
  hub.rt.workerSessions.tick()
  await new Promise(resolve => setImmediate(resolve))
  hub.rt.workerSessions.tick()
  assert.equal((await run('worker_inspect', east)).status, 'done')
  assert.equal(hub.messages.length, 3)
  assert.match(hub.messages.at(-1).text, /verified/)
  assert.equal(hub.messages.at(-1).toId, 'router')
  assert.equal(sent.filter(entry => entry.data.action === 'worker-start').length, 2)
  assert.equal(registry.listenerCount('botActionResult'), 0)
})

test('only the owner polls through AC and wakes, never a shadow or a replacement node', { skip }, async () => {
  const { hub, registry, nodes, sent, run } = await routerCluster()
  const args = { kind: 'github', config: { repo: 'org/example', watch: ['issues'] } }
  await assert.rejects(run('watch', { ...args, bot: 'old' }), /Update AI Cluster/)
  await assert.rejects(run('watch', { kind: 'mail', config: {}, bot: 'east' }), /local only/)
  await assert.rejects(run('watch', { kind: 'folder', config: { path: '.' }, bot: 'east' }), /local only/)
  await assert.rejects(run('watch', { ...args, config: { ...args.config, private: true }, bot: 'east' }), /local only/)
  assert.equal(sent.length, 0)
  let number = 1
  let calls = 0
  nodes.get('east').rt.config = { events: { request: async (url, { etag }) => {
    calls++
    assert.equal(etag, number === 1 ? undefined : '"first"')
    assert.match(url, /org\/example\/issues/)
    return { status: 200, etag: '"first"', text: JSON.stringify([{ number, state: 'open', title: 'check me', body: 'private' }]) }
  } } }
  await run('watch', { ...args, bot: 'east' })
  const w = hub.bot.eventWatches[0]
  const tick = async () => { w.nextAt = 0; await hub.rt.workerSessions.events.tick() }
  await tick()
  assert.equal(calls, 1)
  assert.ok(w.cursor)
  assert.equal(hub.messages.length, 0)
  assert.equal(nodes.get('east').bot.eventWatches, undefined)
  const pinned = hub.rt.state.bots.east.worker
  pinned.online = false
  number++
  await tick()
  assert.equal((await run('list_watches', { status: 'error' })).length, 1)
  pinned.online = true
  pinned.nodeId = 'west'
  await tick()
  assert.equal(sent.length, 1)
  pinned.nodeId = 'east'
  await tick()
  await tick()
  assert.equal(calls, 3)
  assert.equal(hub.messages.length, 1)
  assert.equal(hub.messages[0].toId, 'router')
  assert.deepEqual((await run('read_event', { id: hub.messages[0].exchangeId })).titles, ['Issue #2 open: check me'])
  assert.equal(nodes.get('east').messages.length, 0)
  assert.ok(sent.every(f => f.id === 'east' && f.data.action === 'event-probe'))
  assert.equal(registry.listenerCount('botActionResult'), 0)
})

test('AC internal probes pin the original node, isolate same-id Bots and never transfer transcripts or room data', { skip }, async () => {
  const { hub, nodes, run, sent } = await routerCluster()
  const args = { kind: 'session', bot: 'east', config: { events: ['reply'] } }
  await assert.rejects(run('watch', { ...args, bot: 'old' }), /Update/)
  await assert.rejects(run('watch', { ...args, kind: 'room', config: { roomId: 'r' } }))
  const events = hub.rt.workerSessions.events
  const { id } = await run('watch', args)
  await events.tick()
  const east = nodes.get('east')
  const west = nodes.get('west')
  west.rt.workerSessions.events.turn('same-id', 1, { replied: true })
  await events.check(hub.bot, id)
  assert.equal(hub.messages.length, 0)
  east.rt.workerSessions.events.turn('same-id', 2, { replied: true })
  hub.rt.state.bots.east.worker.online = false
  await events.check(hub.bot, id)
  assert.equal(hub.messages.length, 0)
  hub.rt.state.bots.east.worker.online = true
  await events.check(hub.bot, id)
  assert.deepEqual((await events.read(hub.bot, hub.messages[0].exchangeId)).titles, ['session.reply'])
  assert.equal(east.bot.eventWatches, undefined)
  assert.ok(sent.every(f => f.id === 'east' && JSON.stringify(f.data.params) === '{"kind":"session"}'))
  const row = { workId: 'task-1', botId: 'same-id', status: 'running', resultSummary: 'private' }
  east.rt.coordDb = { getWork: () => row }
  const task = await run('watch', { bot: 'east', kind: 'work', config: { workId: 'task-1' } })
  await events.check(hub.bot, task.id)
  row.status = 'done'
  east.bot.private = true
  await events.check(hub.bot, task.id)
  assert.equal(hub.messages.length, 1)
  east.bot.private = false
  await events.check(hub.bot, task.id)
  const done = await events.read(hub.bot, hub.messages[1].exchangeId)
  assert.deepEqual(done.titles, ['work.completed'])
  assert.doesNotMatch(JSON.stringify(done), /private/)
})

test('AC keyword probes search on the reader, defer misses and promote label changes without leaking bodies', { skip }, async () => {
  const { hub, registry, nodes, run } = await routerCluster()
  const args = { kind: 'github', bot: 'east', only: ['iOS'], config: { repo: 'org/example', watch: ['issues'] } }
  const caps = registry.nodes.get('east').hello.caps
  registry.nodes.get('east').hello.caps = caps.filter(c => c !== 'bot-event-filter/1')
  await assert.rejects(run('watch', args), /keyword filtering/)
  registry.nodes.get('east').hello.caps = caps
  const issues = []
  nodes.get('east').rt.config = { events: { request: async () => ({ status: 200, text: JSON.stringify(issues) }) } }
  const { id } = await run('watch', args)
  const poll = () => hub.rt.workerSessions.events.check(hub.bot, id)
  await poll()
  issues.push({ number: 1, state: 'open', title: 'scenarios', body: 'not forwarded' })
  await poll()
  assert.equal(hub.messages.length, 0)
  assert.equal(hub.bot.eventWatches[0].aside.count, 1)
  assert.equal(hub.rt.workerSessions.events.center().events[0].id, hub.bot.eventWatches[0].aside.id)
  issues[0].labels = [{ name: 'iOS bug' }]
  await poll()
  await poll()
  assert.equal(hub.messages.length, 1)
  assert.equal(nodes.get('east').messages.length, 0)
  assert.doesNotMatch(JSON.stringify(hub.bot), /not forwarded|iOS bug/)
  const event = await run('read_event', { id: hub.messages[0].exchangeId })
  assert.equal(event.aside.count, 1)
  assert.equal(hub.bot.eventWatches[0].aside, undefined)
})
