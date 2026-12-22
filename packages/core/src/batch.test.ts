import { describe, expect, it } from 'vitest'
import { splitBatches } from './batch.ts'
import type { PeriscatEvent } from './types.ts'

const ev = (i: number, name = 'clicked'): PeriscatEvent => ({
  id: `id-${i}`,
  name,
  ts: '2026-01-01T00:00:00.000Z',
  actor: 'user',
})
const size = (events: PeriscatEvent[]) => new TextEncoder().encode(JSON.stringify(events)).length

describe('splitBatches', () => {
  it('returns [] for no events', () => {
    expect(splitBatches([], 200_000)).toEqual([])
  })

  it('groups 120 small events as 50, 50 and 20', () => {
    const groups = splitBatches(Array.from({ length: 120 }, (_, i) => ev(i)), 200_000)
    expect(groups.map((g) => g.length)).toEqual([50, 50, 20])
  })

  it('keeps order', () => {
    const events = Array.from({ length: 7 }, (_, i) => ev(i))
    expect(splitBatches(events, 200_000, 3).flat()).toEqual(events)
  })

  it('never exceeds maxBytes, measured in UTF-8 bytes', () => {
    const events = Array.from({ length: 40 }, (_, i) => ({
      ...ev(i),
      props: { text: 'ñ'.repeat(100) },
    }))
    const maxBytes = 4000
    const groups = splitBatches(events, maxBytes)
    expect(groups.length).toBeGreaterThan(1)
    for (const g of groups) expect(size(g) + 512).toBeLessThanOrEqual(maxBytes)
    expect(groups.flat()).toEqual(events)
  })

  it('drops an event that alone exceeds maxBytes', () => {
    const big = { ...ev(1), props: { text: 'x'.repeat(2000) } }
    const small = ev(2)
    expect(splitBatches([small, big, ev(3)], 1000)).toEqual([[small, ev(3)]])
  })
})
