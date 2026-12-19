// #region minimal
import { createAtalvik } from '@atalvik/web'

export const atalvik = createAtalvik({ key: 'atk_pub_your_key', site: 'public' })

atalvik.track('quote_requested', { plan: 'pro', seats: 5 })
// #endregion

declare const user: { id: string }
declare const account: { id: string; name: string }

// #region identify
// after sign-in: your internal ids, never an email address
atalvik.identify(user.id)
atalvik.setAccount(account.id, account.name)
// #endregion

// #region sign-out
export function onSignOut() {
  atalvik.reset()
}
// #endregion
