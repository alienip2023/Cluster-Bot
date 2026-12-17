import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveSessionContext } from '../src/host/plugins/index.js'
import { normalizeFailureCode } from '../src/host/overload.js'

test('room identities survive segment changes without inventing a member', () => {
  const rt = {
    roomOf: id => id === 'r' ? { id, name: 'Team' } : undefined,
    botOf: id => ({ id, name: 'Writer' }),
    roomOwners: new Map([['current', 'r']]),
    pastOwners: new Map([['old', { roomId: 'r' }]]),
    groupOwners: new Map([['member', { botId: 'b', roomId: 'r' }]]),
  }
  for (const sessionId of ['r', 'current', 'old']) {
    assert.deepEqual(resolveSessionContext(rt, sessionId), { sessionId, botId: null, botName: null, roomId: 'r', roomName: 'Team' })
  }
  assert.deepEqual(resolveSessionContext(rt, { agent: { session: { id: 'member' } } }), {
    sessionId: 'member', botId: 'b', botName: 'Writer', roomId: 'r', roomName: 'Team',
  })
  assert.equal(resolveSessionContext(rt, 'other').roomId, null)
  assert.equal(resolveSessionContext(rt, {}).sessionId, null)
})

test('a byte limit cannot be solved by compacting the same session repeatedly', () => {
  const code = 'CONTEXT_WINDOW_EXCEEDED'
  assert.equal(normalizeFailureCode({ code, status: 413, message: 'Payload too large' }), 'REQUEST_TOO_LARGE')
  assert.equal(normalizeFailureCode({ code, message: 'Maximum context length exceeded, 128000 tokens' }), code)
})
