export type PropValue = string | number | boolean
export type Props = Record<string, PropValue>
export type Actor = 'user' | 'system'
export type IdMode = 'stored' | 'memory'

export interface PeriscatEvent {
  id: string
  name: string
  ts: string
  actor: Actor
  userId?: string
  accountId?: string
  accountName?: string
  anonymousId?: string
  idMode?: IdMode
  sessionId?: string
  path?: string
  props?: Props
  appVersion?: string
}

export interface Batch {
  v: 1
  key?: string
  sdk: { name: string; version: string }
  sentAt: string
  events: PeriscatEvent[]
}

export interface SendResult {
  accepted: number
  rejected: number
  failed: number
}
