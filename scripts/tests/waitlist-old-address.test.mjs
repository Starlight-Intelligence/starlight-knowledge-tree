// Records stored before addresses were lowercased keep their position and answers.
//
//   node --test scripts/tests/waitlist-old-address.test.mjs
//
// Runs the real route against an in-memory store. The two scripts are rendered in JavaScript here.

import { registerHooks } from 'node:module'
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'

const src = new URL('../../apps/web/src/', import.meta.url).href
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') return { url: 'data:text/javascript,export const NextResponse = Response', shortCircuit: true }
    if (specifier.startsWith('@/')) return next(src + specifier.slice(2) + '.ts', context)
    if (specifier.startsWith('./') && context.parentURL?.startsWith(src) && !specifier.endsWith('.ts')) return next(specifier + '.ts', context)
    return next(specifier, context)
  },
})
process.env.KV_REST_API_URL = 'https://kv.example'
process.env.KV_REST_API_TOKEN = 'test-token'
delete process.env.RESEND_API_KEY
const store = await import(src + 'lib/demand-capture/store.ts')
const { POST } = await import(src + 'app/api/waitlist/route.ts')

const ID = 'starlight-knowledge-tree'
let positions, signals, count
const oldRecord = (email, position, extra = {}) => {
  positions.set(email, String(position))
  signals.set(email, JSON.stringify({ productId: ID, email, role: 'founder', priceBand: '100-299', source: '/scale', updatedAt: '2026-11-01T00:00:00.000Z', ...extra }))
  count += 1
}

function adopt(email) {
  if (positions.has(email)) return 0
  const old = [...positions].filter(([k]) => k.trim().toLowerCase() === email).sort((a, b) => a[1] - b[1])[0]
  if (!old) return 0
  positions.set(email, old[1])
  positions.delete(old[0])
  if (signals.has(old[0]) && !signals.has(email)) {
    signals.set(email, JSON.stringify({ ...JSON.parse(signals.get(old[0])), email, position: Number(old[1]) }))
    signals.delete(old[0])
  }
  return Number(old[1])
}

beforeEach(() => {
  positions = new Map()
  signals = new Map()
  count = 0
  globalThis.fetch = async (_url, init) => {
    const [op, ...args] = JSON.parse(init.body)
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 3))
    const hash = (name) => (name.endsWith(':signals') ? signals : positions)
    if (op === 'eval' && args[0] === store.ADOPT_OLD_ADDRESS_SCRIPT) return Response.json({ result: adopt(args[4]) })
    if (op === 'eval' && args[0] === store.CLAIM_POSITION_SCRIPT) {
      if (!positions.has(args[4])) positions.set(args[4], String(++count))
      return Response.json({ result: Number(positions.get(args[4])) })
    }
    if (op === 'hget') return Response.json({ result: hash(args[0]).get(args[1]) ?? null })
    if (op === 'hset') return Response.json({ result: hash(args[0]).set(args[1], args[2]) && 1 })
    if (op === 'get') return Response.json({ result: String(count) })
    return Response.json({ error: 'ERR unexpected' }, { status: 400 })
  }
})

const join = async (body) => {
  const res = await POST(new Request('https://site.example/api/waitlist', { method: 'POST', body: JSON.stringify({ productId: ID, consent: true, ...body }) }))
  return { status: res.status, body: await res.json() }
}

for (const typed of ['Alice@Example.test', 'alice@example.test', ' ALICE@example.test ']) {
  test(`an old mixed-case record is found again as "${typed}"`, async () => {
    oldRecord('Alice@Example.test', 1)
    oldRecord('bob@example.test', 2)
    const { status, body } = await join({ email: typed })
    assert.equal(status, 200)
    assert.equal(body.position, 1)
    assert.equal(count, 2, 'nobody is counted twice')
    assert.deepEqual([...positions.keys()].sort(), ['alice@example.test', 'bob@example.test'])
    assert.deepEqual([...signals.keys()].sort(), ['alice@example.test', 'bob@example.test'])
    const kept = JSON.parse(signals.get('alice@example.test'))
    assert.equal(kept.email, 'alice@example.test')
    assert.equal(kept.priceBand, '100-299')
    assert.equal(kept.source, '/scale')
  })
}

test('new answers go into the moved record, not back under the old address', async () => {
  oldRecord('Alice@Example.test', 1)
  await join({ email: 'Alice@Example.test', role: 'researcher' })
  assert.deepEqual([...signals.keys()], ['alice@example.test'])
  const kept = JSON.parse(signals.get('alice@example.test'))
  assert.equal(kept.role, 'researcher')
  assert.equal(kept.priceBand, '100-299')
})

test('racing joins for an old address agree on its position', async () => {
  oldRecord('Alice@Example.test', 1)
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => join({ email: i % 2 ? 'alice@example.test' : 'ALICE@EXAMPLE.TEST' })))
  assert.deepEqual(new Set(results.map((r) => r.body.position)), new Set([1]))
  assert.equal(count, 1)
  assert.equal(positions.size, 1)
})

test('a new address still gets the next position, and no consent touches nothing', async () => {
  oldRecord('Alice@Example.test', 1)
  assert.equal((await join({ email: 'Carol@Example.test' })).body.position, 2)
  assert.equal((await join({ email: 'alice@example.test', consent: false })).status, 400)
  assert.ok(positions.has('Alice@Example.test'))
})
