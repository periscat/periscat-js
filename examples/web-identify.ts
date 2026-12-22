import { createPeriscat } from '@periscat/web'

declare const user: { id: string }
declare const account: { id: string; name: string }
declare function bannerAccepted(): boolean

// #region identify
const periscat = createPeriscat({ key: 'psc_pub_your_key', site: 'app' })

// after sign-in: your internal ids, never an email address
periscat.identify(user.id) // before setAccount: a different user also clears the previous account
periscat.setAccount(account.id, account.name)
// #endregion

// #region public-identify
const visits = createPeriscat({ key: 'psc_pub_your_key', site: 'public', consent: bannerAccepted() })
visits.identify(user.id) // in the same tick: the first view is recorded a moment later
// #endregion
