# Periscat for JavaScript

[Español](README.md)

> **Pre-release (0.1.0).** The Periscat service is not open to the public yet. Sending events requires a key, and there is no public sign-up to get one for now. Without a key, the packages do nothing.

Two small packages that send usage events to Periscat: which screens and features the people using your product actually use.

| Package | Where it runs | Requirements |
| --- | --- | --- |
| `@periscat/web` | Browser | A browser with `fetch` and `crypto.randomUUID`, which exists only in secure contexts (HTTPS or `localhost`). Under 5 KB gzipped. |
| `@periscat/node` | Servers, serverless functions | Node.js 20 or later. |

Neither has runtime dependencies or install scripts. Both ship TypeScript types and are published for ESM and CommonJS.

## Installation

```sh
npm install @periscat/web
npm install @periscat/node
```

Install only the one you need. `pnpm add` and `yarn add` work too.

## Keys

| Key | Starts with | Where it goes |
| --- | --- | --- |
| Public | `psc_pub_` | In the browser. Anyone who opens your page can see it; it is meant only for sending events. |
| Secret | `psc_sec_` | Only on the server, read from an environment variable. Never in code, in the repository, or in a bundle that reaches the browser. |

Each package refuses the other kind of key: `@periscat/web` ignores a secret key and `@periscat/node` ignores a public one. With `debug: true` it says so in the console.

## Browser

### Minimal example

<!-- example: examples/web.ts#minimal -->
```ts
import { createPeriscat } from '@periscat/web'

export const periscat = createPeriscat({ key: 'psc_pub_your_key', site: 'public' })

periscat.track('quote_requested', { plan: 'pro', seats: 5 })
```

With the default options, the module records `session_started` and a `page_viewed` on page load and on every route change (`pushState`, `replaceState` and the back button). Events are sent in batches: 5 seconds after the first waiting event arrives, or as soon as there are 20. When the page is closed or hidden, it tries to send the oldest pending events, up to 60 KB, with one `keepalive` request per batch and no retries. If a send fails because of a network or server error, it is retried up to 3 times, after a random wait of up to 1, 4 and 16 seconds; each attempt waits up to 10 seconds.

The browser queue holds up to 200 events; when it is full, the oldest are dropped. The events of a send that fails on its last retry are lost: they are not kept for later.

If the service rejects the key (401 or 403), the client stops sending until the page is reloaded: it drops the queue and records no more events. If it answers 429, the events stay in the queue (with the same limit of 200) and no request goes out until the wait is over: the one `Retry-After` asks for plus up to 1 second, or, without that header, 5 seconds plus a random one whose ceiling doubles with each 429 in a row (so a 429 never makes it send more often than usual). The wait never exceeds about 5 minutes. While it lasts, `flush()` finishes without sending and the send on leaving the page is skipped. If the 429 answers that exit send itself, those events are lost.

The service can also send orders in the body of any response, in the `control` field. With `stop: true` the client does the same as on a 401. With `minIntervalSeconds` it waits from then on at least that long between one request and the next (clamped to 5 to 3600 seconds): one batch of up to 50 events goes out per interval and the rest wait in the queue, with the same limit of 200. Within the interval `flush()` sends nothing, but hiding or closing the page does send one batch of up to 50 events even if the interval has not passed (not during a 429 wait); what exceeds that batch stays queued and is lost if the page closes. A missing or malformed body is ignored.

Calling `createPeriscat` again with the same key and the same `host` (for example with hot reload or `React.StrictMode`) returns the same client: views and listeners are not duplicated.

`createPeriscat` does not fail on the server: without `window` it returns a client that does nothing, so you can call it in code that is also rendered on the server.

Options:

| Option | Default | What it does |
| --- | --- | --- |
| `key` | | Public key. |
| `site` | `'public'` | `'public'` or `'app'`. See the next section. |
| `consent` | not set | Whether the person agreed (`true`), declined (`false`) or is not known yet (not set) to an identifier being stored in their browser. Only matters with `site: 'public'`. See below. |
| `appVersion` | | Your application's version, up to 64 characters; it goes through the same text filter as properties. Added to every event. |
| `host` | `https://in.periscat.com` | Where events are sent. |
| `autoPageViews` | `true` | With `false` no views are recorded automatically; call `periscat.page()` yourself. |
| `routePattern` | | Function that returns the pattern of the current route. See below. |
| `debug` | `false` | Writes warnings with `console.warn`. They never include the key or event data. |

### Public site and app

`site` decides what is stored in the person's browser.

| | `'public'` | `'app'` |
| --- | --- | --- |
| For | Open sites: the people who arrive are anonymous. | Systems with a sign-in. |
| Without consent (`consent` not set or `false`) | The anonymous identifier lives only in memory and lasts one page load. Nothing is written to the browser. | Always stored. |
| With consent | The anonymous identifier and the session are stored in `localStorage` (`periscat_anon` and `periscat_session`). | Same. |
| "Do Not Track" and Global Privacy Control | If the browser sends either when the client is created, the module does nothing. | Not applied. |
| `identify()` | Affects only later events. | Also assigns the user to the events that were still waiting. |

In both cases only `localStorage` is used: there are no cookies, and requests are sent without credentials. If `localStorage` is blocked or full, the module keeps working in memory. A session ends after 30 minutes without activity.

With `site: 'app'`, whoever runs the system is responsible for telling their users and employees that usage is measured.

### Consent on a public site

<!-- example: examples/web-consent.ts#consent -->
```ts
const periscat = createPeriscat({
  key: 'psc_pub_your_key',
  site: 'public',
  consent: bannerAccepted(), // what the visitor chose on an earlier visit
})

// from your consent banner
export const accept = () => periscat.setConsent(true)
export const decline = () => periscat.setConsent(false)
```

Omitting `consent` means "not known yet": the module works in memory and neither reads, uses, writes nor deletes anything in `localStorage`, not even what an earlier visit stored, with one exception: `reset()` deletes it (see [Signing out](#signing-out)). Otherwise only an explicit `consent: false` or a `setConsent(false)` deletes the `periscat_anon` and `periscat_session` keys (`setConsent(false)` also when it was not known). `setConsent(true)` starts using storage and, if an identifier is already stored, adopts it together with its session if that is still active.

### Asynchronous consent banner

<!-- example: examples/web-consent.ts#consent-async -->
```ts
const later = createPeriscat({ key: 'psc_pub_your_key', site: 'public' }) // consent omitted: not known yet

// the banner answers some time later (or the visitor never answers)
void bannerAnswer().then((accepted) => later.setConsent(accepted))
```

Until the banner answers, events go out with an in-memory identifier (`idMode: 'memory'`). If two tabs or loads accept later, both end up with the same identifier and the same session. Events that were already queued before the answer keep the in-memory identifier they were created with.

### Withdrawing consent

When consent was in effect (`consent: true` or an earlier `setConsent(true)`), `setConsent(false)`:

- deletes the stored identifier and session and creates a new identifier in memory;
- discards the whole event queue, including events identified with `identify()`, because they carry the stored session;
- stops the retries of the sends in progress and does not start the batches of that send that had not gone out;
- makes leaving the page resend none of the above.

A request that has already left for the network cannot be recalled. Events you record afterwards are sent normally, with the in-memory identifier. Without consent in effect, `setConsent(false)` discards nothing (but deletes the keys), and with `site: 'app'` it changes nothing.

After withdrawing consent, events following `identify()` still carry `userId` until you call `reset()`: the withdrawal deletes what is in storage, not the user your application declared.

### Several tabs

Before each event, if this client stored its anonymous identifier successfully, it compares it with storage (one more `localStorage` read per event, besides the one it already does for the session):

- Missing on a public site: another tab withdrew consent (or called `reset()` without knowing it). This tab does what `setConsent(false)` does (memory, new identifier and session, queue discarded, retries cancelled) and does not write its earlier values back.
- Missing on `site: 'app'`: someone cleared it. A new identifier and session are created and stored.
- Different (another tab called `reset()`): it is adopted together with the stored session, and the earlier session is never written back. So after a `reset()` in tab A, person 2 signing in does not get person 1's `sessionId`.

A storage that can be read but not written, or that throws, is not taken for a withdrawal and does not create a new session per event. The other tab keeps its in-memory `userId` until your application calls `reset()` or `identify()` there: the module cannot tell from storage who signed in.

### Identifying users and accounts

<!-- example: examples/web-identify.ts#identify -->
```ts
const periscat = createPeriscat({ key: 'psc_pub_your_key', site: 'app' })

// after sign-in: your internal ids, never an email address
periscat.identify(user.id) // before setAccount: a different user also clears the previous account
periscat.setAccount(account.id, account.name)
```

Use your system's internal identifier, never an email address or other personal data. An identifier that contains `@` or `%40`, is empty or is longer than 128 characters is ignored (with `debug: true` a warning is printed, without the value); the module does not recognize an email address written another way. An `identify()` with an invalid identifier forgets the previous user just as `reset()` does, so later events never go out under the wrong person, and a `setAccount()` with an invalid identifier forgets the account. Once there is a `userId`, events no longer carry the anonymous identifier.

Switching users without calling `reset()` also clears the account: call `identify()` before `setAccount()`. If person 1 never signs out and person 2 signs in on the same browser within 30 minutes, they share a session: call `reset()` on sign-out.

`accountName` is sent with the first event that gets the `accountId` after `setAccount` (with `site: 'app'` that can be an event that was already waiting), not with every event. If a consent withdrawal discards that event, the name is pending again.

**On a public site**, `identify()` only affects later events. The first view is recorded a moment after the client is created, so for it to count for that user, `identify()` must run synchronously right after `createPeriscat`:

<!-- example: examples/web-identify.ts#public-identify -->
```ts
const visits = createPeriscat({ key: 'psc_pub_your_key', site: 'public', consent: bannerAccepted() })
visits.identify(user.id) // in the same tick: the first view is recorded a moment later
```

If the person is only known later, that view counts as an anonymous visitor's. That is why the identification examples use `site: 'app'`.

### Signing out

<!-- example: examples/web.ts#sign-out -->
```ts
export function onSignOut() {
  periscat.reset()
}
```

Call `reset()` on sign-out. It forgets the user and the account, ends the session and creates a new anonymous identifier. Without it, later events keep carrying the previous user and account, and, if the anonymous identifier is stored in the browser, it stays the same for the next person who uses it. Events that were already waiting are sent with the data they had.

On a public site, if you call `reset()` while consent is still unknown (`consent` not set and no `setConsent` yet), `periscat_anon` and `periscat_session` are deleted (only deleted: not read or written), so that the next person does not get the previous one's identifier or session, not even after a redirect or a reload. Two consequences: another tab that does have consent sees the identifier missing and takes it as a withdrawal (it goes to memory and discards its queue); and if you call `reset()` when nobody signed out, a returning visitor counts as a new one.

Do not await the browser's `flush()` before a sign-out redirect: with the service down it can take over a minute (up to 4 attempts of 10 seconds and waits of up to 1, 4 and 16 seconds). Call `reset()` and redirect; what is pending is sent when the page is left.

### Route pattern

Every browser event, page views and the ones from `track`, carries the route in `path`, without query parameters or hash. With `routePattern` (or with `periscat.page('/users/:id')`) you send your router's pattern (`/users/:id`); if you don't provide it, or the function returns `undefined` or throws, the real path is used. In both cases the module strips the query and the hash, and replaces with `:id` the segments made only of digits, UUIDs and the ones that contain `@` or `%40`. In the real path, segments longer than 24 characters are replaced too; in a pattern you provide they are kept, unless the segment is longer than 24 characters and contains a digit. An optional parameter such as `:lang?` is kept as `:lang`.

A view is not repeated when the real path and the pattern are the same as the previous view's; if either changes it is another view (`page('/a')` then `page('/b')` at one URL are two). A page the browser restores from its back/forward cache (`pageshow` with `persisted`) counts as a view even if the path has not changed. With `autoPageViews: false` no automatic view is counted.

If you call `createPeriscat` again with the same key and `host` but other options (`site`, `consent`, `appVersion`, `autoPageViews` or `routePattern`), the first client is returned and the new options are ignored; with `debug: true` a warning is printed.

The module calls `routePattern` shortly after each URL change, so the examples match `window.location.pathname` against the application's routes instead of depending on the router's internal state. The router examples use `site: 'app'`, the usual choice for an application with sign-in; on a public site, leave it as `'public'`.

**React Router 5**

<!-- example: examples/react-router-5.ts -->
```ts
import { createPeriscat } from '@periscat/web'
import { matchPath } from 'react-router-dom'

// the path of each <Route> in your app
const patterns = ['/users/:id/edit', '/users/:id', '/']

createPeriscat({
  key: 'psc_pub_your_key',
  site: 'app',
  routePattern: () =>
    patterns.find((path) => matchPath(window.location.pathname, { path, exact: true })),
})
```

**React Router 7** (`createBrowserRouter` with an array of routes)

<!-- example: examples/react-router-7.ts -->
```ts
import { createPeriscat } from '@periscat/web'
import { matchRoutes, type RouteObject } from 'react-router'

// the array you pass to createBrowserRouter(routes)
const routes: RouteObject[] = [
  {
    path: '/',
    children: [
      { index: true },
      { path: 'users/:id' },
      { path: 'invoices', children: [{ path: ':invoiceId/edit' }] },
    ],
  },
]

// joins the matched route paths: '/', 'invoices', ':invoiceId/edit' -> '/invoices/:invoiceId/edit'
function patternOf(pathname: string): string | undefined {
  const matches = matchRoutes(routes, pathname)
  if (!matches) return undefined
  const joined = matches.reduce((acc, { route }) => {
    if (!route.path) return acc
    return route.path.startsWith('/') ? route.path : `${acc}/${route.path}`
  }, '')
  return '/' + joined.split('/').filter(Boolean).join('/')
}

createPeriscat({
  key: 'psc_pub_your_key',
  site: 'app',
  routePattern: () => patternOf(window.location.pathname),
})
```

**TanStack Router**

<!-- example: examples/tanstack-router.ts -->
```ts
import { createPeriscat } from '@periscat/web'
import { rootRouteId } from '@tanstack/react-router'
import { router } from './router' // the result of your createRouter(...)

createPeriscat({
  key: 'psc_pub_your_key',
  site: 'app',
  routePattern: () => {
    const leaf = router.matchRoutes(window.location.pathname).at(-1)
    return leaf && leaf.routeId !== rootRouteId ? leaf.fullPath : undefined
  },
})
```

TanStack Router writes parameters as `$userId`, so patterns arrive as `/users/$userId`.

If the application is served under a prefix, `window.location.pathname` includes it: in React Router 5 and TanStack Router remove it before matching (with `basepath`, `router.matchRoutes` expects the path without it), and in React Router 7 pass it as the third argument, `matchRoutes(routes, pathname, basename)`.

**Hash router**

<!-- example: examples/hash-router.ts -->
```ts
import { createPeriscat } from '@periscat/web'

// the route of each screen of your app, as it appears after the "#"
const patterns = ['/ventas/:id', '/ventas', '/']
const matches = (pattern: string, route: string) =>
  new RegExp('^' + pattern.replace(/:\w+/g, '[^/]+') + '$').test(route)

createPeriscat({
  key: 'psc_pub_your_key',
  site: 'app',
  // with a hash router the pathname never changes, so the route comes from the hash
  routePattern: () => {
    const route = window.location.hash.slice(1).split('?')[0] ?? ''
    return patterns.find((pattern) => matches(pattern, route))
  },
})
```

With a hash router (`/#/ventas/1`) the module never reads the hash: the real path is always the same, so you need `routePattern` (or `page()` with the pattern) to tell screens apart. Hash changes trigger the automatic views (tested in Chromium); each screen with a different pattern counts as a view. Two consecutive visits to the same pattern (`#/ventas/1` then `#/ventas/2`) count as one, because the module only compares the real path and the pattern.

### Content Security Policy (CSP)

If your page sets `Content-Security-Policy`, allow the events' destination in `connect-src`, for example `connect-src 'self' https://in.periscat.com` (or your `host`). Otherwise the browser blocks the sends.

## Server

### Serverless function

<!-- example: examples/node.ts#handler -->
```ts
import { createPeriscat } from '@periscat/node'

const periscat = createPeriscat({ key: process.env.PERISCAT_SECRET_KEY })

export async function handler(event: { userId: string; accountId: string }) {
  periscat.track({
    name: 'report_generated',
    userId: event.userId,
    accountId: event.accountId,
    props: { format: 'pdf', pages: 12 },
  })

  const sent = await periscat.flush() // { accepted, rejected, failed }, never throws
  if (sent.failed) console.warn(`${sent.failed} analytics events were lost`)

  return { statusCode: 200 }
}
```

Create the client outside the handler so it is reused between invocations. `track` only queues; nothing is sent until `flush()`. Wait for `await periscat.flush()` before responding: a serverless function can be frozen as soon as it responds, and whatever is still in the queue would be lost.

`flush()` never throws or rejects. It returns how many events ended up in each outcome:

| Field | Meaning |
| --- | --- |
| `accepted` | Events the server accepted. |
| `rejected` | Events the server answered it did not accept, for example one that is not in the catalog. |
| `failed` | Events that could not be delivered and were dropped: network error, timeout, error response other than 429, or an event that could not be measured to build the batch. |

Failed events are not retried on the next `flush()`. `timeoutMs` (2000 ms by default) is the total time of one `flush()`: it covers the first attempt, the wait (random, up to 200 ms) and the retry. After a network error, a 5xx or a 408 response it is retried once after that wait, only if there is time left inside that total. If there is more than one batch (up to 50 events or 200 KB each), they are sent in parallel and share that time. After a normal `flush()` with failed events, for the next 30 seconds each `flush()` makes a single attempt of at most 500 ms, with no retry. Failures in that state do not extend the 30 seconds: once they pass, the next `flush()` gets the full time again, so a slow but healthy service recovers. A `flush()` that delivers everything ends that state earlier. The queue holds up to 1000 events; when it is full the oldest are dropped, and with `debug: true` a warning is printed once per fill.

**Worst case with the service down:** the first `flush()` takes up to `timeoutMs` (2 seconds by default) and the following ones up to 500 ms for 30 seconds. While the service stays down, a `flush()` that takes up to the full `timeoutMs` happens again once every 30 seconds. Keep `timeoutMs`, and the time your function spends on `flush()`, below the function's timeout, leaving margin for whatever it does after the `flush()`.

Options: `key`, `host`, `appVersion` and `debug` mean the same as in the browser. `timeoutMs` exists only on the server; the browser waits up to 10 seconds per attempt and this cannot be changed. With `debug: true`, an invalid `userId`, `accountId` or `id` prints a warning without the value. `actor: 'system'` marks events that no person did directly (scheduled jobs, webhooks); the default is `'user'`.

**Rejected key and limits.** After a 401 or 403 the client stops for the rest of the process: it drops the queue (the dropped events count in `failed` of that `flush()`), `track` records nothing and nothing else is sent. After a 429, the events of that send stay in the queue (with the same limit of 1000, the oldest dropped first) and count neither as delivered nor as failed; until the wait is over (`Retry-After` plus up to 1 second, or a random wait that grows with each 429 in a row, never more than about 5 minutes), `flush()` returns zeros without sending. The module sets no timers: they go out with the first `flush()` after the wait. If the process ends or the function is not invoked again before that, they are lost.

**The `control` field.** In the body of any response, `control.stop: true` stops the client like a 401, and `control.minIntervalSeconds` (clamped to 5 to 3600) sets the minimum time between requests from then on: a `flush()` sends one batch of up to 50 events and leaves the rest queued, and before the interval has passed it returns zeros. Requests that had already left together are not affected. A missing or malformed body is ignored.

### Retrying without duplicates

<!-- example: examples/node.ts#retry -->
```ts
// a retry of the same invoice sends the same id and ts, so it is not counted twice
periscat.track({
  name: 'invoice_paid',
  id: `invoice_paid_${invoice.id}`,
  ts: new Date(invoice.paidAt),
  userId: invoice.userId,
  actor: 'system',
})
```

If the module is not given an `id`, it generates a new UUID for every event. If your function is retried and records the same fact again, Periscat would count it twice. Pass an `id` derived from the fact itself (the invoice or order identifier) and, if the fact already happened, its `ts`. Periscat deduplicates by `id`. The service rejects events that are more than 72 hours old or dated in the future, so a very late retry with the original `ts` can be rejected (it shows up in `rejected`). The `id` can be up to 128 characters and cannot contain `@` or `%40`; if it is not valid, it is replaced with a UUID.

## Registered events and properties

Event and property names are registered in Periscat's catalog. The server ignores what is not registered. An unregistered property is removed and the event is kept. An unregistered event is not stored, although its name is counted so it can be registered. What came before the registration is not recovered. The server answers unregistered events as rejected, and `flush()` counts them in `rejected`.

`page_viewed` and `session_started` are automatic in the browser and reserved: `track` ignores them, in both packages.

## Limits

- Event and property names: `^[a-z][a-z0-9_]{0,63}$`. An event with another name is ignored; a property with another name is removed.
- Up to 20 properties per event; the rest are dropped.
- Values: text of up to 200 characters (the excess is cut), a finite number, or a boolean. Other values are removed.
- Text that looks like an email address (also written with `%40`) or a JWT is removed. This is a safety net, not a guarantee: it does not recognize all personal data. Do not send personal data in properties, identifiers or account names.
- Identifiers (`userId`, `accountId`, `id`): up to 128 characters, no `@` or `%40`, not empty. A finite number is converted to text.
- A request carries up to 50 events and 200 KB (UTF-8 bytes). Larger batches are split.

Whatever breaks a limit is corrected or dropped, without throwing errors.

## What is sent

Each event has these fields:

| Field | Browser | Server | Content |
| --- | --- | --- | --- |
| `id` | Yes | Yes | Event UUID. On the server you can provide it. |
| `name` | Yes | Yes | Event name. |
| `ts` | Yes | Yes | When the event happened, ISO 8601 UTC. On the server you can provide it. |
| `actor` | Yes (`user`) | Yes | `user` or `system`. |
| `userId` | After `identify()` | If you give it | Your internal user identifier. |
| `accountId` | After `setAccount()` | If you give it | Your internal account identifier. |
| `accountName` | With the first event that gets the `accountId` after `setAccount()` | If you give `accountId` | Account name. |
| `anonymousId` | While there is no `userId` | No | Random browser UUID. |
| `idMode` | With `anonymousId` | No | `stored` if the identifier is stored in the browser, `memory` if it lasts one page load. |
| `sessionId` | Yes | No | UUID of the current session. |
| `path` | Yes, on every event | No | The `routePattern` or `page()` pattern (without query or hash, with digits, UUIDs, `@` and long segments with digits replaced by `:id`); without it, the real path without query or hash and with segments that look like identifiers replaced by `:id`. |
| `props` | If you give them | If you give them | Properties that passed the limits. |
| `appVersion` | If you set the option | If you set the option | Your application's version. |

Each request adds `v` (the format version, 1), `sentAt` (the send time), `sdk` (`{ name, version }`: the sending package, `@periscat/web` or `@periscat/node`, and its version) and the key: in the body from the browser, in the `Authorization` header from the server.

## What is never sent

- Query parameters and the URL hash: only the path is read. The browser does not send the `Referer` header either (requests use `referrerPolicy: 'no-referrer'`), even if the page declares a more open policy.
- Form contents, page text, page title or referrer: the module does not read them.
- Cookies: browser requests are sent without credentials.
- The secret key from the browser, and the key or event data in the console, not even with `debug: true`.

In addition, the module discards identifiers with `@`, a path segment with `@` (it is replaced with `:id`), and text values that look like an email address or a JWT, in properties, account names and `appVersion`. This is a safety net that does not recognize all personal data: do not send personal data.

## What the server sees besides the event

Every HTTP request shows the receiver the IP address of the sender and the browser's standard headers, such as `User-Agent` and `Origin`. They are not part of the event and the module cannot prevent them. What the service does with them is not defined by this code.

## Without a key

Without a key of the right kind, the packages do nothing: `track` records nothing, `flush()` finishes immediately and no connection is opened. On the server `flush()` returns `{ accepted: 0, rejected: 0, failed: 0 }`. No error is thrown, so a missing environment variable does not break your application. With `debug: true` a warning is printed.

A browser without `fetch` or without `crypto.randomUUID` does not send anything either. `crypto.randomUUID` exists only in secure contexts, so a page served over plain HTTP, other than `localhost`, measures nothing.

## Ad blockers

Ad and tracking blockers, and some corporate networks, can block browser requests, and the module has no way of knowing. Send the events you cannot afford to lose (payments, sign-ups, any figure that carries money or decisions) from the server with `@periscat/node`, and use the browser for navigation and interface usage.

## Development

Requires Node.js 22.18 or later and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm build           # builds the packages and copies LICENSE into each
pnpm typecheck       # includes the examples in examples/
pnpm test
pnpm test:e2e        # Playwright with Chromium
pnpm size
pnpm check:docs      # the code blocks in the READMEs are identical to examples/
pnpm check:package   # packs, installs and compiles what would be published
```

The examples in this README live in `examples/` and are compiled with the rest of the code. `scripts/check-docs.mjs` verifies that every `ts` block is identical to its file.

## Security

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
