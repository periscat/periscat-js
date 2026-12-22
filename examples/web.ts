// #region minimal
import { createPeriscat } from '@periscat/web'

export const periscat = createPeriscat({ key: 'psc_pub_your_key', site: 'public' })

periscat.track('quote_requested', { plan: 'pro', seats: 5 })
// #endregion

// #region sign-out
export function onSignOut() {
  periscat.reset()
}
// #endregion
