import { createAtalvik } from '@atalvik/web'

declare const user: { id: string }
declare const account: { id: string; name: string }
declare function bannerAccepted(): boolean

// #region identify
const atalvik = createAtalvik({ key: 'atk_pub_your_key', site: 'app' })

// after sign-in: your internal ids, never an email address
atalvik.identify(user.id) // before setAccount: a different user also clears the previous account
atalvik.setAccount(account.id, account.name)
// #endregion

// #region public-identify
const visits = createAtalvik({ key: 'atk_pub_your_key', site: 'public', consent: bannerAccepted() })
visits.identify(user.id) // in the same tick: the first view is recorded a moment later
// #endregion
