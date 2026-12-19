# Changelog

This project follows [Semantic Versioning](https://semver.org/) and the format of [Keep a Changelog](https://keepachangelog.com/).

## 0.1.0 - unreleased

First version of both packages.

### Added

- `@atalvik/web`: browser SDK with automatic `page_viewed` and `session_started` events, route patterns through `routePattern`, anonymous identifier and session stored only with consent on public sites (`site: 'public'`) and always on `site: 'app'`, `identify`, `setAccount`, `setConsent`, `reset` and `flush`. Delivers pending events when the page is hidden, up to 60 KB. Under 5 KB gzipped.
- `@atalvik/node`: server SDK with `track` and a `flush` that never throws and returns `{ accepted, rejected, failed }`. Accepts your own `id` and `ts` so a retry does not duplicate events.
- Event format v1, with limits of 20 properties per event, 200 characters per text value, 50 events and 200 KB per request.
- Both packages have no runtime dependencies and no install scripts, and are published for ESM and CommonJS with types.
- `debug: true` prints warnings, never the key or event data; with it, `@atalvik/node` also warns once each time its queue of 1000 events overflows.
- Privacy: browser requests carry no `Referer` (`referrerPolicy: 'no-referrer'`). Withdrawing consent with `setConsent(false)` on a public site clears the whole queue, stops the retries of sends in progress and stops `flushOnExit` from resending them. Values that look like an email address now include `%40`-encoded ones, and `appVersion` goes through the same filter in both packages. Optional route parameters (`:lang?`) are kept in route patterns.
- Release checks: `scripts/check-package.mjs` (contents of the package, install and compile as a customer) and `scripts/check-docs.mjs` (README code blocks match `examples/`).
- Release: `RELEASING.md` describes the first-release setup (environment reviewers, trusted publishers, private vulnerability reporting); `scripts/publish-if-new.sh` skips a package whose version is already on npm.
