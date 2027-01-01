import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { initiative, dutyPrompt } from '../src/host/initiative.js'
import { externalWatches } from '../src/host/event-watches.js'
import { reportableBots } from '../src/host/roster-join.js'

function setup(bot = { id: 'a' }) {
  const sent = []
  const saved = []
  const rt = {
    state: { bots: { a: bot } }, botOf: id => rt.state.bots[id], chatOf: id => id, selfOf: id => id, live: new Map(),
    deliver: async m => sent.push(m), save: async () => saved.push(structuredClone(bot)),
  }
  const pace = initiative(rt, () => !rt.locked, rt.save)
  const events = externalWatches(rt, () => !rt.locked, rt.save)
  const set = (text = 'Check regressions', on = true) => pace.change(bot, { action: 'set', revision: pace.view(bot).revision, text, on })
  const look = async () => { bot.initiative.look.at = 0; await pace.tick() }
  const end = (text, reason) => pace.end(bot, { ids: [sent.at(-1).exchangeId], text, reason, tokens: pace.tokenCount({ inputTokens: 12, outputTokens: 2 }) })
  return { bot, sent, rt, pace, saved, set, look, end, events }
}

test('only the owning idle Bot runs; successful checks, silence, interruptions and costs have separate outcomes', async () => {
  const { bot, sent, rt, pace, set, look, end } = setup()
  await pace.tick()
  assert.equal(sent.length, 0)
  await set()
  assert.match(dutyPrompt(bot), /Check regressions/)
  rt.state.bots.a2 = { ...structuredClone(bot), id: 'a2', origin: 'joined', worker: { home: 'remote' } }
  rt.state.bots.a2.initiative.look.at = 0
  rt.live.set('a', { turn: 4 })
  await look()
  assert.equal(sent.length, 0)
  rt.live.clear()
  await Promise.all([look(), pace.tick()])
  assert.equal(sent.length, 1)
  assert.equal(sent[0].toId, 'a')
  end('Verified change')
  assert.equal(pace.view(bot).today.results, 1)
  assert.ok(bot.initiative.look.at > Date.now())
  await look()
  assert.match(sent.at(-1).text, /Verified change/)
  end('[PASS]')
  assert.equal(bot.initiative.look.idle, 1)
  await look()
  end('Incomplete', { kind: 'max-tokens' })
  assert.equal(bot.initiative.look.idle, 2)
  assert.ok(bot.initiative.look.at > Date.now() + 7100000)
  assert.equal(pace.view(bot).today.results, 1)
  assert.equal(pace.view(bot).today.tokens, 42)
  await look()
  end('', { kind: 'aborted', reason: { kind: 'user' } })
  await look()
  assert.equal(sent.length, 4)
  assert.equal(pace.view(bot).held, true)
  pace.user(bot, 'a', {})
  assert.equal(pace.view(bot).held, false)
  assert.ok(pace.view(bot).look.at > Date.now() + 299000)
  const row = reportableBots(rt.state.bots)[0]
  assert.equal(row.initiativeState, 'active')
  assert.doesNotMatch(JSON.stringify(row), /Verified change|regressions/)
  bot.private = true
  assert.equal(reportableBots(rt.state.bots)[0].initiativeState, undefined)
})

test('replace, cancel and recover one promised return independently of duty checks', async () => {
  const { bot, pace, rt, saved, set, look, sent, end } = setup()
  await pace.plan(bot, { in_minutes: 5, for: 'Review' })
  const old = pace.view(bot).next
  await pace.plan(bot, { in_minutes: 6, for: 'Build' })
  await assert.rejects(pace.change(bot, { action: 'cancel', returnId: old.id }))
  await set()
  await look()
  rt.live.set('a', { info: { exchangeId: sent[0].exchangeId } })
  await pace.plan(bot, { in_minutes: 30, for: 'Verify release' })
  end('[PASS]')
  assert.equal(bot.initiative.look.plan, 'Verify release')
  assert.equal(bot.initiative.next.plan, 'Build')
  rt.live.set('a', { info: { exchangeId: 'evt_untrusted' } })
  await assert.rejects(pace.plan(bot, { in_minutes: 0 }))
  const cold = setup(saved.at(-1))
  cold.bot.initiative.next.at = 0
  await cold.pace.tick()
  await cold.pace.tick()
  assert.equal(cold.sent.length, 1)
  assert.match(cold.sent[0].text, /Build/)
  cold.end('OK')
  assert.equal(cold.pace.view(cold.bot).next, undefined)
  assert.equal(cold.bot.initiative.look.plan, 'Verify release')
  await cold.pace.plan(cold.bot, { in_minutes: 1, for: 'Check' })
  await cold.pace.plan(cold.bot, { in_minutes: 0 })
  assert.equal(cold.bot.initiative.next, undefined)
})

test('a duty worker report stays scoped and a short check does not retrigger its own folder', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'duty-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { bot, rt, set, pace, events, look, end, sent } = setup({ id: 'a', workDir: dir })
  rt.guarded = rt.privateClash = async () => false
  await set()
  const dutyId = bot.initiative.id
  const w = await events.create(bot, { kind: 'folder', config: { path: '.' } }, dutyId)
  await events.check(bot, w.id)
  await look()
  await writeFile(join(dir, 'self.md'), 'own change')
  end('Checked')
  await events.check(bot, w.id)
  assert.equal(sent.length, 1)
  bot.remoteWorkers = [{ id: 'worker-test', dutyId }]
  const exchangeId = 'worker-test:1:done'
  rt.live.set('a', { info: { exchangeId } })
  assert.equal(pace.scope(bot), dutyId)
  pace.end(bot, { ids: [exchangeId], text: 'Verified', tokens: 5 })
  assert.equal(pace.view(bot).today.results, 2)
  await events.check(bot, w.id)
  await writeFile(join(dir, 'other.md'), 'later')
  await events.check(bot, w.id)
  assert.equal(sent.length, 2)
  assert.ok(sent.at(-1).exchangeId.startsWith('evt_auto_' + dutyId + '_'))
})

test('switching off or losing the team lease during a durable send prevents a wake', async () => {
  for (const action of ['off', 'lease', 'user']) {
    const { rt, bot, sent, look, set, pace } = setup()
    await set()
    rt.teamWriteLease = () => ({})
    let lost = false
    rt.assertTeamWriteLease = () => { if (lost) throw new Error('lost') }
    rt.save = async args => {
      assert.equal(args.requireDurable, true)
      if (action === 'off') await set('', false)
      else if (action === 'lease') lost = true
      else pace.user(bot, 'a', {})
    }
    await look()
    assert.equal(sent.length, 0)
  }
})

test('duty watches follow pause and removal; user watches are independent and stale creation fails', async () => {
  const { rt, bot, set, events, pace } = setup()
  rt.chatOf = id => id
  const args = { kind: 'session', config: { events: ['reply'] } }
  await set()
  const id = bot.initiative.id
  const own = await events.create(bot, args, id)
  const user = await events.create(bot, { kind: 'session', config: { events: ['error'] } })
  await assert.rejects(events.remove(bot, user.id, id))
  await pace.change(bot, { action: 'hold', revision: 1 })
  assert.deepEqual(reportableBots(rt.state.bots)[0].watchCounts, { active: 1, paused: 1, error: 0 })
  await assert.rejects(events.check(bot, own.id))
  await events.check(bot, user.id)
  await pace.change(bot, { action: 'resume', revision: 2 })
  await events.check(bot, own.id)
  await set('', false)
  assert.deepEqual(bot.eventWatches.map(w => w.id), [user.id])
  await assert.rejects(events.create(bot, args, id))
  await assert.rejects(pace.change(bot, { action: 'resume', revision: 1 }))
})
