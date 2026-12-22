import type { PeriscatEvent } from './types.ts'

const ENVELOPE_BYTES = 512

export function splitBatches(events: PeriscatEvent[], maxBytes: number, maxEvents = 50): PeriscatEvent[][] {
  const enc = new TextEncoder()
  const limit = maxBytes - ENVELOPE_BYTES
  const groups: PeriscatEvent[][] = []
  let group: PeriscatEvent[] = []
  let bytes = 0
  for (const e of events) {
    const size = enc.encode(JSON.stringify(e)).length
    if (size > limit) continue
    if (group.length && (group.length >= maxEvents || bytes + 1 + size > limit)) {
      groups.push(group)
      group = []
      bytes = 0
    }
    bytes += group.length ? 1 + size : size
    group.push(e)
  }
  if (group.length) groups.push(group)
  return groups
}
