import { createAtalvik } from '@atalvik/web'

declare function bannerAccepted(): boolean
declare function bannerAnswer(): Promise<boolean>

// #region consent
const atalvik = createAtalvik({
  key: 'atk_pub_your_key',
  site: 'public',
  consent: bannerAccepted(), // what the visitor chose on an earlier visit
})

// from your consent banner
export const accept = () => atalvik.setConsent(true)
export const decline = () => atalvik.setConsent(false)
// #endregion

// #region consent-async
const later = createAtalvik({ key: 'atk_pub_your_key', site: 'public' }) // consent omitted: not known yet

// the banner answers some time later (or the visitor never answers)
void bannerAnswer().then((accepted) => later.setConsent(accepted))
// #endregion
