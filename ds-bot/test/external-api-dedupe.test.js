import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApiRoutes } from '../src/host/api/routes.js'

test('event dedupe is isolated by token, source and target book across reloads', async t => {
  const books = new Map()
  const bots = { b1: { id: 'b1' }, b2: { id: 'b2' }, bp: { id: 'bp', private: true } }
  const rt = {
    home: '/unused', ctx: {}, state: { bots, rooms: {} },
    botOf: id => bots[id],
    ledger: {
      records: book => books.get(book) ?? [],
      lastSeq: book => (books.get(book) ?? []).length,
      append: (book, record) => books.set(book, [...(books.get(book) ?? []), record]),
      written: async () => {},
    },
  }
  const principal = keyId => ({ keyId, name: keyId, hasScope: () => true, assertBotAccess: () => ({ ok: true }), canAccessBot: () => true })
  const first = principal('token-one')
  const second = principal('token-two')
  const body = { source: 'same-source', eventId: 'same-event', summary: 'External input', target: { kind: 'bot', id: 'b1' } }
  const open = () => {
    const routes = createApiRoutes(rt, { auth: {}, runs: {}, sseClients: new Set() })
    t.after(() => routes.dispose())
    return routes.service
  }
  const service = open()
  const initial = await service.ingestEvent(first, body)
  assert.equal(initial.status, 'accepted')
  assert.equal((await service.ingestEvent(first, body)).ledgerEventId, initial.ledgerEventId)
  assert.equal((await service.ingestEvent(first, body)).status, 'duplicate')
  const independent = await service.ingestEvent(second, body)
  assert.equal(independent.status, 'accepted')
  assert.notEqual(independent.ledgerEventId, initial.ledgerEventId)
  assert.equal((await service.ingestEvent(first, { ...body, target: { kind: 'bot', id: 'b2' } })).ledgerEventId, initial.ledgerEventId)
  const privateBody = { ...body, target: { kind: 'bot', id: 'bp' } }
  assert.equal((await service.ingestEvent(first, privateBody)).status, 'accepted')
  assert.equal((await service.ingestEvent(first, privateBody)).status, 'duplicate')
  assert.equal((await service.ingestEvent(first, { ...body, source: 'other-source' })).status, 'accepted')
  for (let i = 0; i < 2; i += 1) {
    assert.equal((await service.ingestEvent(first, { ...body, eventId: '' })).status, 'accepted')
  }
  const reloaded = open()
  assert.equal((await reloaded.ingestEvent(first, body)).ledgerEventId, initial.ledgerEventId)
  assert.equal((await reloaded.ingestEvent(second, body)).ledgerEventId, independent.ledgerEventId)
  assert.equal((await reloaded.ingestEvent(principal('third-token'), body)).status, 'accepted')
  await assert.rejects(service.ingestEvent({ ...first, hasScope: () => false }, body), { status: 403 })
})

test('push watches consume only explicit local targets and survive missed notifications through the API ledger', async t => {
  const { externalWatches } = await import('../src/host/event-watches.js')
  const bots = { a: { id: 'a' }, b: { id: 'b' } }
  const rows = []
  const messages = []
  const rt = {
    home: '/unused', ctx: {}, state: { bots, rooms: {} }, botOf: id => bots[id],
    deliver: async m => messages.push(m),
    ledger: { records: () => rows, lastSeq: () => rows.length, append: (_, row) => rows.push(row), written: async () => {} },
  }
  const principal = { keyId: 'local', name: 'local', hasScope: () => true, assertBotAccess: () => ({ ok: true }), canAccessBot: () => true }
  const routes = createApiRoutes(rt, { auth: {}, runs: {}, sseClients: new Set() })
  t.after(() => routes.dispose())
  const send = body => routes.service.ingestEvent(principal, { source: 'ci', type: 'failed', title: 'Build', body: 'private', ...body })
  await send({ botId: 'a' })
  const events = externalWatches(rt, () => true, async () => {})
  rt.workerSessions = { events }
  const { id } = await events.create(bots.a, { kind: 'push', config: { match: { sourceId: 'ci', eventTypes: ['failed'] } } })
  for (const body of [{}, { botId: 'b' }, { botId: 'a', type: 'ok' }]) assert.deepEqual((await send(body)).matchedSubscriptions, [])
  await send({ botId: 'a', dryRun: true })
  await events.check(bots.a, id)
  assert.equal(messages.length, 0)
  const payload = { botId: 'a', eventId: 'id1' }
  assert.deepEqual((await send(payload)).matchedSubscriptions, [id])
  await new Promise(setImmediate)
  assert.equal((await send(payload)).status, 'duplicate')
  delete rt.workerSessions
  await send({ botId: 'a' })
  await events.check(bots.a, id)
  await events.check(bots.a, id)
  assert.equal(messages.length, 2)
  assert.doesNotMatch(JSON.stringify(bots), /"private"/)
})
