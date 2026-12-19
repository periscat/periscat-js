// #region minimal
import { createAtalvik } from '@atalvik/web'

export const atalvik = createAtalvik({ key: 'atk_pub_your_key', site: 'public' })

atalvik.track('quote_requested', { plan: 'pro', seats: 5 })
// #endregion

// #region sign-out
export function onSignOut() {
  atalvik.reset()
}
// #endregion
