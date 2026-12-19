import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { classifyResumeFailure as classifyResume, mayReplay } from '../src/host/local-agents/resume-safety.js'
import { install } from '../src/host/coordination.js'
import { fakeContext } from './fake-ctx.js'

const rejected = { attempted: true, rejected: true, promptSubmitted: false, producedOutput: false }

test('CLASS-AFTER', () => {
  for (const record of [{ ...rejected, producedOutput: true }, { ...rejected, promptSubmitted: true }]) {
    const cls = classifyResume(record)
    assert.equal(cls, 'after-accept')
    assert.equal(mayReplay(cls), false)
  }
})

test('CLASS-BEFORE', () => {
  const cls = classifyResume(rejected)
  assert.equal(cls, 'before-accept')
  assert.equal(mayReplay(cls), true)
})

test('CLASS-UNKNOWN', () => {
  for (const record of [{}, { attempted: true }, { rejected: true }]) {
    const cls = classifyResume(record)
    assert.equal(cls, 'unknown')
    assert.equal(mayReplay(cls), false)
  }
})

// DSH checkpoints live in SQLite. Admission requires explicit negative
// evidence, not just a prompt error or an interrupted turn/end.
function checkpoint(t, record, tail = []) {
  const ctx = fakeContext()
  const home = mkdtempSync(join(tmpdir(), 'cluster-resume-class-'))
  const rt = {
    ctx, home, state: { bots: { a: { id: 'a' } } }, hasLoaded: () => true,
    botOf: id => ({ id }), chatOf: () => 'chat-a', readOnly: () => undefined,
  }
  install(rt)
  rt.readSessionEvidence = async () => ({
    status: 'ok', persisted: true,
    events: [{ type: 'turn/start', data: { turn: 1 } }, ...tail],
  })
  t.after(async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true })
  })
  rt.coordination.upsertTurn('chat-a', { botId: 'a', turn: 1, since: 1, ...record })
  return rt.coordination
}

test('REPLAY-SKIP: no replay after output or submission', async t => {
  const journal = checkpoint(t, { ...rejected, producedOutput: true, promptSubmitted: true })
  const recover = t.mock.fn(() => true)
  await journal.reconcileReceipts(recover)
  assert.equal(recover.mock.callCount(), 0)
})

test('REPLAY-ONCE: only a successful admission retires the checkpoint', async t => {
  const journal = checkpoint(t, rejected)
  const recover = t.mock.fn(() => true)
  await journal.reconcileReceipts(recover)
  await journal.reconcileReceipts(recover)
  assert.equal(recover.mock.callCount(), 1)
  assert.equal(recover.mock.calls[0].arguments[1].exchangeId, 'resume:chat-a:1')
  assert.equal(journal.loadInitialState().turns['chat-a'], undefined)
})

test('INSTALL-BEFORE: retain a rejected pre-submit checkpoint if admission fails', async t => {
  const journal = checkpoint(t, rejected)
  const recover = t.mock.fn(() => false)
  await journal.reconcileReceipts(recover)
  assert.equal(recover.mock.callCount(), 1)
  assert.equal(classifyResume(journal.loadInitialState().turns['chat-a']), 'before-accept')
})

test('INSTALL-AFTER: an unfinished tool call supersedes stale rejection evidence', async t => {
  const journal = checkpoint(t, rejected, [{ type: 'tool/call', data: { callId: 'open' } }])
  const recover = t.mock.fn(() => true)
  await journal.reconcileReceipts(recover)
  assert.equal(recover.mock.callCount(), 0)
  assert.equal(journal.loadInitialState().turns['chat-a'].turn, 1)
})
