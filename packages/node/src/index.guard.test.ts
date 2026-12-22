import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@periscat/core', async (orig) => {
  const core = await orig<typeof import('@periscat/core')>()
  return {
    ...core,
    // pretend one event cannot be measured, the way a serialization failure would
    splitBatches: (events: { name: string }[], ...rest: [number, number?]) => {
      if (events.some((e) => e.name === 'poison')) throw new Error('cannot serialize')
      return core.splitBatches(events as never, ...rest)
    },
  }
})

import { createPeriscat } from './index.ts'

const sent: any[] = []
beforeEach(() => {
  sent.length = 0
  vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    sent.push(...body.events)
    return new Response(JSON.stringify({ accepted: body.events.length, rejected: [] }), { status: 202 })
  })
})

describe('splitBatches failing', () => {
  it('drops only the event that cannot be batched, counts it as failed, and does not reject', async () => {
    const node = createPeriscat({ key: 'psc_sec_test' })
    node.track({ name: 'fine_one', id: 'a' })
    node.track({ name: 'poison', id: 'b' })
    node.track({ name: 'fine_two', id: 'c' })
    expect(await node.flush()).toEqual({ accepted: 2, rejected: 0, failed: 1 })
    expect(sent.map((e) => e.id)).toEqual(['a', 'c'])
  })

  it('the next flush is not contaminated', async () => {
    const node = createPeriscat({ key: 'psc_sec_test' })
    node.track({ name: 'poison' })
    await node.flush()
    node.track({ name: 'fine_one', id: 'n' })
    expect(await node.flush()).toEqual({ accepted: 1, rejected: 0, failed: 0 })
    expect(sent.map((e) => e.id)).toEqual(['n'])
  })
})
