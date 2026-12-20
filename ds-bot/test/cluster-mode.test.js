import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { clusterMode } from '../src/host/cluster-mode.js'
import { fakeContext } from './fake-ctx.js'

function isolate(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cluster-mode-'))
  const old = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  return dir
}

test('first choice spans plugin contexts, takes effect on restart and rejects unknown modes', t => {
  const dir = isolate(t)
  const root = {}
  const context = () => ({ [Symbol.for('cordis.root')]: root })
  const bot = clusterMode(context(), () => false)
  assert.deepEqual(bot.view(), { active: 'standalone', selected: 'standalone', firstRun: true })
  assert.throws(() => bot.select('auto'), /Invalid cluster mode/)
  const second = clusterMode(context(), () => false)
  bot.select('alliance')
  assert.deepEqual(second.view(), { active: 'standalone', selected: 'alliance', firstRun: false })
  const restarted = clusterMode({}, () => false)
  assert.equal(restarted.standalone, false)
  restarted.select('standalone')
  assert.equal(clusterMode({}, () => assert.fail('explicit choice must skip probing')).standalone, true)
  writeFileSync(join(dir, 'cluster-mode.json'), '{')
  assert.equal(clusterMode({}, () => true).standalone, true)
})

test('standalone skips network effects and freezes durable joined prompts without disabling local work', async t => {
  const dir = isolate(t)
  writeFileSync(join(dir, 'cluster-mode.json'), '{"mode":"standalone"}')
  const ctx = fakeContext({ services: { 'remote-agent:role': 'worker' } })
  const rt = createRuntime(ctx, { home: join(dir, 'bot') })
  try {
    await rt.load()
    assert.equal(rt.clusterMode.standalone, true)
    assert.equal(typeof rt.deliver, 'function')
    assert.equal(rt.link.available(), false)
    assert.deepEqual(ctx.calls.filter(call => /provide remote-agent:|model gateway|memory federation|joined roster|node team check|Bot network|work across machines|team act|shared capabilities|joined Bot settings/.test(call)), [])
    rt.state.replicas = { remote: { queuedPrompts: [{ queueId: 'old', requestId: 'prev' }] } }
    rt.joinedQueue.resume('remote')
    await assert.rejects(rt.joinedQueue.enqueue('remote', { requestId: 'new' }), { code: 'bot/refused' })
    assert.deepEqual(rt.state.replicas.remote.queuedPrompts, [{ queueId: 'old', requestId: 'prev' }])
  } finally {
    await ctx.dispose()
  }
})
