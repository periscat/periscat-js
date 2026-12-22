# Changelog

This project follows [Semantic Versioning](https://semver.org/) and the format of [Keep a Changelog](https://keepachangelog.com/).

## 0.1.0 - unreleased

First version of both packages.

### Added

- `@periscat/web`: browser SDK with automatic `page_viewed` and `session_started` events, route patterns through `routePattern`, anonymous identifier and session stored only with consent on public sites (`site: 'public'`) and always on `site: 'app'`, `identify`, `setAccount`, `setConsent`, `reset` and `flush`. Delivers pending events when the page is hidden, up to 60 KB. Under 5 KB gzipped.
- `@periscat/node`: server SDK with `track` and a `flush` that never throws and returns `{ accepted, rejected, failed }`. Accepts your own `id` and `ts` so a retry does not duplicate events.
- Event format v1, with limits of 20 properties per event, 200 characters per text value, 50 events and 200 KB per request.
- Both packages have no runtime dependencies and no install scripts, and are published for ESM and CommonJS with types.
- `debug: true` prints warnings, never the key or event data; with it, `@periscat/node` also warns once each time its queue of 1000 events overflows.
- Privacy: browser requests carry no `Referer` (`referrerPolicy: 'no-referrer'`). Withdrawing consent with `setConsent(false)` on a public site clears the whole queue, stops the retries of sends in progress and stops `flushOnExit` from resending them. Values that look like an email address now include `%40`-encoded ones, and `appVersion` goes through the same filter in both packages. Optional route parameters (`:lang?`) are kept in route patterns.
- Consent: omitting `consent` on a public site means "not known yet" (memory mode, storage neither read, written nor deleted, except that `reset()` deletes); otherwise only `consent: false` or `setConsent(false)` deletes. Before each event the browser client compares its stored identifier with storage, so a withdrawal or `reset()` in another tab is not undone. A `reset()` while consent is unknown deletes the stored identifier and session (without reading or writing them), so the next person does not get them, on this load or a later one; after a `reset()` without consent, `setConsent(true)` does not adopt what is stored.
- Screens: page views dedupe on the real path plus the pattern; patterns keep long literal segments; hash-router, CSP and bfcache (`pageshow`) notes; `createPeriscat` warns under `debug` when called again with other options.
- People: an invalid id passed to `identify()` or `setAccount()` clears the previous user or account; ids with `%40` are rejected; `accountName` goes with the first event that gets the account id.
- Server: `timeoutMs` is the total budget of one flush (2000 ms by default); after a failed flush, flushes make one attempt of at most 500 ms for 30 s; failures inside that window do not extend it.
- Wire format: every request carries `sdk: { name, version }`. Format version `v` is 1: the service ignores unknown fields and answers 400 to a `v` it does not know, which the SDKs do not retry; the SDKs ignore unknown response fields.
- Rejected key: after a 401 or 403 the client drops its queue and sends nothing else for the rest of the page load (browser) or process (server); with `debug: true` it warns once.
- Rate limits: after a 429 the events stay queued, within the same limits, and no request goes out until `Retry-After` (seconds or HTTP date) or, without it, an exponential backoff with full jitter (in the browser, on top of the 5 s cadence) has passed; the wait is capped at 5 minutes plus 1 s of jitter.
- Server control: any response body may carry `control: { stop?, minIntervalSeconds? }`. `stop: true` acts like a rejected key; `minIntervalSeconds` (clamped to 5..3600) is the minimum time between requests from then on, with the events queued meanwhile; hiding or leaving the page still sends one batch.
- Every retry wait is random between zero and its base (full jitter).
- Release checks: `scripts/check-package.mjs` (contents of the package, install and compile as a customer) and `scripts/check-docs.mjs` (README code blocks match `examples/`).
- Release: `RELEASING.md` lists the blockers and the first-release setup (environment reviewers, first publish, trusted publishers, private vulnerability reporting); `release.yml` builds, packs and checks the tarballs in a job without publish rights, and the publish job runs the scripts of the tag and publishes exactly those two tarballs, after checking the name and version inside each; `scripts/publish-if-new.sh` skips a package whose version is already on npm.
