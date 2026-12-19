// The v2 JSON snapshot is import-only. New checkpoints and receipts must be
// atomic in SQLite, including when another turn starts during reconciliation.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { install as installJournal } from '../src/host/coordination.js'
import { openCoordinationDb } from '../src/host/coordination-db.js'
import { install as installResume } from '../src/host/resume.js'
import { fakeContext } from './fake-ctx.js'
import { readNotes as oldReadNotes } from './fixtures/old-read-notes.js'

const first = { botId: 'a', since: 1, turn: 1 }
const second = { botId: 'b', since: 2, turn: 1 }
const legacy = { turns: { a: first }, queued: { b: [{ at: 5, args: { toId: 'b', exchangeId: 'e1', text: 'hi' } }] } }
const terminal = { status: 'ok', persisted: true, events: [
  { type: 'turn/start', data: { turn: 1 } },
  { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
] }

function setup(t, readOnly = () => undefined) {
  const home = mkdtempSync(join(tmpdir(), 'cluster-recovery-'))
  const failures = []
  const bots = { a: { id: 'a' }, b: { id: 'b' } }
  const rt = {
    ctx: fakeContext(), home, readOnly, hasLoaded: () => true, state: { bots },
    botOf: id => bots[id], chatOf: id => id, noteFailure: failure => failures.push(failure),
  }
  installJournal(rt)
  installResume(rt)
  const file = join(home, 'inflight.json')
  t.after(async () => {
    await rt.ctx.dispose()
    rt.coordDb?.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const migrate = () => {
    if (readOnly() === undefined) rt.coordDb ??= openCoordinationDb({ path: join(home, 'work-scheduler.sqlite') })
    return rt.migrateLegacyToCoordDb()
  }
  return { rt, file, failures, migrate, journal: rt.coordination }
}

test('unversioned JSON is readable before acquiring a write lock', t => {
  const { file, journal } = setup(t, () => 'reader')
  writeFileSync(file, JSON.stringify(legacy))
  const { turns, queued } = journal.loadInitialState()
  assert.deepEqual({ turns, queued }, oldReadNotes(file))
  assert.equal(existsSync(journal.dbPath), false)
})

test('import preserves the original bytes for rollback and writes new receipts only to SQLite', t => {
  const { file, journal } = setup(t)
  writeFileSync(file, JSON.stringify(legacy))
  assert.ok(journal.syncLegacyInflight().imported)
  journal.upsertDelivery('b', { exchangeId: 'e2', toId: 'b' })
  assert.deepEqual(oldReadNotes(file), legacy)
  renameSync(file, file + '.migrated')
  journal.close()
  assert.deepEqual(journal.loadInitialState().queued.b.map(item => item.args.exchangeId), ['e1', 'e2'])
  assert.deepEqual(journal.loadInitialState().turns, legacy.turns)
  assert.equal(existsSync(file), false)
})

for (const table of ['active_turns', 'deliveries', 'meta']) {
  test('aborting migration at ' + table + ' rolls back all earlier writes; retry is complete', t => {
    const { journal, file } = setup(t)
    const gen = journal.upsertTurn('b', second)
    writeFileSync(file, JSON.stringify(legacy))
    const db = new DatabaseSync(journal.dbPath)
    try {
      db.exec("CREATE TRIGGER fault BEFORE INSERT ON " + table + " BEGIN SELECT RAISE(ABORT, 'injected'); END")
      assert.throws(() => journal.syncLegacyInflight(), /injected/)
      assert.equal(journal.currentGen(), gen)
      assert.deepEqual(db.prepare('SELECT session_id FROM active_turns').all().map(row => row.session_id), ['b'])
      assert.equal(db.prepare('SELECT count(*) n FROM deliveries').get().n, 0)
      assert.equal(readFileSync(file, 'utf8'), JSON.stringify(legacy))
      db.exec('DROP TRIGGER fault')
      assert.ok(journal.syncLegacyInflight().imported)
      assert.deepEqual(journal.loadInitialState().turns, legacy.turns)
      assert.equal(journal.loadInitialState().queued.b.length, 1)
      assert.equal(journal.syncLegacyInflight().imported, false)
    } finally { db.close() }
  })
}

test('a clean SQLite checkpoint leaves no JSON or temporary file', t => {
  const { journal, rt, file } = setup(t)
  journal.upsertTurn('a', first)
  journal.close()
  assert.equal(existsSync(file), false)
  assert.ok(!readdirSync(rt.home).some(name => name.endsWith('.tmp')))
  assert.deepEqual(journal.loadInitialState().turns, { a: first })
})

test('writing a checkpoint during recovery keeps other interrupted turns', async t => {
  const { journal, rt } = setup(t)
  journal.replaceAllTurns({ a: first, b: second })
  rt.readSessionEvidence = async id => {
    if (id === 'a') journal.upsertTurn('a', { ...first, turn: 2 })
    return id === 'a' ? terminal : { status: 'error' }
  }
  await journal.reconcileReceipts()
  assert.deepEqual(journal.loadInitialState().turns, { a: { ...first, turn: 2 }, b: second })
})

test('a terminal turn retires before the next Session read finishes', async t => {
  const { journal, rt } = setup(t)
  journal.replaceAllTurns({ a: first, b: second })
  const reads = []
  rt.readSessionEvidence = async id => {
    reads.push(id)
    if (id === 'b') assert.deepEqual(journal.loadInitialState().turns, { b: second })
    return terminal
  }
  await journal.reconcileReceipts()
  assert.deepEqual(reads, ['a', 'b'])
  assert.deepEqual(journal.loadInitialState().turns, {})
})

test('a stale JSON generation cannot resurrect a retired turn', t => {
  const { file, journal } = setup(t)
  const gen = journal.upsertTurn('a', first)
  journal.upsertTurn('a', { ...first, turn: 2 })
  journal.upsertTurn('a', undefined)
  writeFileSync(file, JSON.stringify({ ...legacy, _coordGen: gen }))
  assert.equal(journal.syncLegacyInflight().imported, false)
  assert.deepEqual(journal.loadInitialState().turns, {})
})

for (const origin of ['joined', 'peer']) {
  test('a stale ' + origin + ' mirror cannot become a locally running turn', t => {
    const { rt, file, migrate } = setup(t)
    rt.state.bots.a.origin = origin
    writeFileSync(file, JSON.stringify({ turns: { a: first, b: second } }))
    migrate()
    assert.notEqual(rt.coordDb.getForegroundWork('a')?.status, 'running')
    assert.equal(rt.coordDb.getForegroundWork('b').status, 'running')
    assert.deepEqual(JSON.parse(readFileSync(file + '.migrated', 'utf8')).turns, { a: first, b: second })
  })
}

test('legacy inbox recovery discards only requests owned by the outgoing work link', t => {
  const { rt, file, migrate } = setup(t)
  rt.state.works = { linked: { to: 'a', remote: { nodeId: 'node' } } }
  const queued = ['linked', 'legacy'].map(exchangeId => ({ at: Date.now(), args: { toId: 'a', exchangeId, text: 'work', role: 'request' } }))
  writeFileSync(file, JSON.stringify({ queued: { a: queued } }))
  migrate()
  assert.deepEqual(rt.coordDb.listInbox('fg:a').map(item => item.payload.exchangeId), ['legacy'])
  assert.equal(migrate(), false)
})

for (const [name, bytes] of [['truncated', '{"turns":'], ['array', '[1,2]'], ['garbage', 'xx\u0000yy']]) {
  test('corrupt ' + name + ' is preserved, warned once and never dispatched', t => {
    const { rt, file, failures, migrate } = setup(t)
    writeFileSync(file, bytes)
    migrate()
    migrate()
    const kept = readdirSync(rt.home).filter(name => name.startsWith('inflight.json.corrupt-'))
    assert.equal(kept.length, 1)
    assert.equal(readFileSync(join(rt.home, kept[0]), 'utf8'), bytes)
    assert.equal(existsSync(file), false)
    assert.deepEqual(failures.map(f => f.level), ['warn'])
    assert.equal(rt.coordDb.listInbox('fg:a').length, 0)
  })
}

test('readOnly prevents every SQLite mutation for any non-undefined value', t => {
  for (const value of [null, 0, '', false, 'follower']) {
    const { journal, rt } = setup(t, () => value)
    assert.equal(journal.upsertTurn('a', first), 0)
    assert.equal(journal.upsertDelivery('b', legacy.queued.b[0].args), 0)
    assert.deepEqual(readdirSync(rt.home), [])
  }
})

test('a follower leaves a corrupt snapshot byte-for-byte intact', t => {
  const { file, migrate, rt } = setup(t, () => 'follower')
  writeFileSync(file, '{bad')
  assert.equal(migrate(), false)
  assert.deepEqual(readdirSync(rt.home), ['inflight.json'])
  assert.equal(readFileSync(file, 'utf8'), '{bad')
})

for (const resumed of [true, false]) {
  test('an interrupted turn without rejection evidence never replays, resumed=' + resumed, async t => {
    const { journal, rt } = setup(t)
    journal.upsertTurn('a', { ...first, resumed })
    rt.readSessionEvidence = async () => ({ ...terminal, events: terminal.events.slice(0, 1) })
    const replay = t.mock.fn()
    await journal.reconcileReceipts(replay)
    assert.equal(replay.mock.callCount(), 0)
    assert.equal(journal.loadInitialState().turns.a.turn, 1)
  })
}
