# Atalvik for JavaScript

[Español](README.md)

> **Pre-release (0.1.0).** The Atalvik service is not open to the public yet. Sending events requires a key, and there is no public sign-up to get one for now. Without a key, the packages do nothing.

Two small packages that send usage events to Atalvik: which screens and features the people using your product actually use.

| Package | Where it runs | Requirements |
| --- | --- | --- |
| `@atalvik/web` | Browser | A browser with `fetch` and `crypto.randomUUID`, which exists only in secure contexts (HTTPS or `localhost`). Under 5 KB gzipped. |
| `@atalvik/node` | Servers, Lambda functions | Node.js 20 or later. |

Neither has runtime dependencies or install scripts. Both ship TypeScript types and are published for ESM and CommonJS.

## Installation

```sh
npm install @atalvik/web
npm install @atalvik/node
```

Install only the one you need. `pnpm add` and `yarn add` work too.

## Keys

| Key | Starts with | Where it goes |
| --- | --- | --- |
| Public | `atk_pub_` | In the browser. Anyone who opens your page can see it; it is meant only for sending events. |
| Secret | `atk_sec_` | Only on the server, read from an environment variable. Never in code, in the repository, or in a bundle that reaches the browser. |

Each package refuses the other kind of key: `@atalvik/web` ignores a secret key and `@atalvik/node` ignores a public one. With `debug: true` it says so in the console.

## Browser

### Minimal example

<!-- example: examples/web.ts#minimal -->
```ts
import { createAtalvik } from '@atalvik/web'

export const atalvik = createAtalvik({ key: 'atk_pub_your_key', site: 'public' })

atalvik.track('quote_requested', { plan: 'pro', seats: 5 })
```

With the default options, the module records `session_started` and a `page_viewed` on page load and on every route change (`pushState`, `replaceState` and the back button). Events are sent in batches: 5 seconds after the first waiting event arrives, or as soon as there are 20. When the page is closed or hidden, it tries to send the oldest pending events, up to 60 KB, with one `keepalive` request per batch and no retries. If a send fails because of a network or server error, it is retried up to 3 times, waiting 1, 4 and 16 seconds; each attempt waits up to 10 seconds.

The browser queue holds up to 200 events; when it is full, the oldest are dropped. The events of a send that fails on its last retry are lost: they are not kept for later.

Calling `createAtalvik` again with the same key and the same `host` (for example with hot reload or `React.StrictMode`) returns the same client: views and listeners are not duplicated.

`createAtalvik` does not fail on the server: without `window` it returns a client that does nothing, so you can call it in code that is also rendered on the server.

Options:

| Option | Default | What it does |
| --- | --- | --- |
| `key` | | Public key. |
| `site` | `'public'` | `'public'` or `'app'`. See the next section. |
| `consent` | `false` | Whether the person already agreed to an identifier being stored in their browser. Only matters with `site: 'public'`. |
| `appVersion` | | Your application's version, up to 64 characters; it goes through the same text filter as properties. Added to every event. |
| `host` | `https://in.atalvik.com` | Where events are sent. |
| `autoPageViews` | `true` | With `false` no views are recorded automatically; call `atalvik.page()` yourself. |
| `routePattern` | | Function that returns the pattern of the current route. See below. |
| `debug` | `false` | Writes warnings with `console.warn`. They never include the key or event data. |

### Public site and app

`site` decides what is stored in the person's browser.

| | `'public'` | `'app'` |
| --- | --- | --- |
| For | Open sites: the people who arrive are anonymous. | Systems with a sign-in. |
| Without consent | The anonymous identifier lives only in memory and lasts one page load. Nothing is written to the browser. | Always stored. |
| With consent | The anonymous identifier and the session are stored in `localStorage` (`atalvik_anon` and `atalvik_session`). | Same. |
| "Do Not Track" and Global Privacy Control | If the browser sends either when the client is created, the module does nothing. | Not applied. |
| `identify()` | Affects only later events. | Also assigns the user to the events that were still waiting. |

In both cases only `localStorage` is used: there are no cookies, and requests are sent without credentials. If `localStorage` is blocked or full, the module keeps working in memory. A session ends after 30 minutes without activity.

With `site: 'app'`, whoever runs the system is responsible for telling their users and employees that usage is measured.

### Consent on a public site

<!-- example: examples/web-consent.ts#consent -->
```ts
const atalvik = createAtalvik({
  key: 'atk_pub_your_key',
  site: 'public',
  consent: bannerAccepted(), // what the visitor chose on an earlier visit
})

// from your consent banner
export const accept = () => atalvik.setConsent(true)
export const decline = () => atalvik.setConsent(false)
```

When consent was in effect (`consent: true` or an earlier `setConsent(true)`), `setConsent(false)`:

- deletes the stored identifier and session and creates a new identifier in memory;
- discards the whole event queue, including events identified with `identify()`, because they carry the stored session;
- stops the retries of the sends in progress and does not start the batches of that send that had not gone out;
- makes leaving the page resend none of the above.

A request that has already left for the network cannot be recalled. Events you record afterwards are sent normally, with the in-memory identifier. Without consent in effect, `setConsent(false)` discards nothing, and with `site: 'app'` it changes nothing.

### Identifying users and accounts

<!-- example: examples/web.ts#identify -->
```ts
// after sign-in: your internal ids, never an email address
atalvik.identify(user.id)
atalvik.setAccount(account.id, account.name)
```

Use your system's internal identifier, never an email address or other personal data. An identifier that contains `@`, is empty or is longer than 128 characters is ignored; the module does not recognize an email address written another way. Once there is a `userId`, events no longer carry the anonymous identifier.

`accountName` is sent with the first event after `setAccount`, not with every event.

### Signing out

<!-- example: examples/web.ts#sign-out -->
```ts
export function onSignOut() {
  atalvik.reset()
}
```

Call `reset()` on sign-out. It forgets the user and the account, ends the session and creates a new anonymous identifier. Without it, later events keep carrying the previous user and account, and, if the anonymous identifier is stored in the browser, it stays the same for the next person who uses it. Events that were already waiting are sent with the data they had.

### Route pattern

Every browser event, page views and the ones from `track`, carries the route in `path`, without query parameters or hash. With `routePattern` you send your router's pattern (`/users/:id`); if you don't provide it, or the function returns `undefined` or throws, the real path is used. In both cases the module strips the query and the hash, and replaces with `:id` the segments made only of digits, the ones longer than 24 characters and the ones that contain `@`. An optional parameter such as `:lang?` is kept as `:lang`.

The module calls `routePattern` shortly after each URL change, so the examples match `window.location.pathname` against the application's routes instead of depending on the router's internal state.

**React Router 5**

<!-- example: examples/react-router-5.ts -->
```ts
import { createAtalvik } from '@atalvik/web'
import { matchPath } from 'react-router-dom'

// the path of each <Route> in your app
const patterns = ['/users/:id/edit', '/users/:id', '/']

createAtalvik({
  key: 'atk_pub_your_key',
  routePattern: () =>
    patterns.find((path) => matchPath(window.location.pathname, { path, exact: true })),
})
```

**React Router 7** (`createBrowserRouter` with an array of routes)

<!-- example: examples/react-router-7.ts -->
```ts
import { createAtalvik } from '@atalvik/web'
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

createAtalvik({
  key: 'atk_pub_your_key',
  routePattern: () => patternOf(window.location.pathname),
})
```

**TanStack Router**

<!-- example: examples/tanstack-router.ts -->
```ts
import { createAtalvik } from '@atalvik/web'
import { rootRouteId } from '@tanstack/react-router'
import { router } from './router' // the result of your createRouter(...)

createAtalvik({
  key: 'atk_pub_your_key',
  routePattern: () => {
    const leaf = router.matchRoutes(window.location.pathname).at(-1)
    return leaf && leaf.routeId !== rootRouteId ? leaf.fullPath : undefined
  },
})
```

TanStack Router writes parameters as `$userId`, so patterns arrive as `/users/$userId`.

If the application is served under a prefix, `window.location.pathname` includes it: in React Router 5 and TanStack Router remove it before matching (with `basepath`, `router.matchRoutes` expects the path without it), and in React Router 7 pass it as the third argument, `matchRoutes(routes, pathname, basename)`.

## Server

### Lambda function

<!-- example: examples/node.ts#lambda -->
```ts
import { createAtalvik } from '@atalvik/node'

const atalvik = createAtalvik({ key: process.env.ATALVIK_SECRET_KEY })

export async function handler(event: { userId: string; accountId: string }) {
  atalvik.track({
    name: 'report_generated',
    userId: event.userId,
    accountId: event.accountId,
    props: { format: 'pdf', pages: 12 },
  })

  const sent = await atalvik.flush() // { accepted, rejected, failed }, never throws
  if (sent.failed) console.warn(`${sent.failed} analytics events were lost`)

  return { statusCode: 200 }
}
```

Create the client outside the handler so it is reused between invocations. `track` only queues; nothing is sent until `flush()`. Wait for `await atalvik.flush()` before responding: a Lambda function can be frozen as soon as it responds, and whatever is still in the queue would be lost.

`flush()` never throws or rejects. It returns how many events ended up in each outcome:

| Field | Meaning |
| --- | --- |
| `accepted` | Events the server accepted. |
| `rejected` | Events the server answered it did not accept, for example one that is not in the catalog. |
| `failed` | Events that could not be delivered and were dropped: network error, timeout, error response, or an event that could not be measured to build the batch. |

Failed events are not retried on the next `flush()`. Each attempt waits up to `timeoutMs` (3000 ms by default). After a network error, a timeout or a 5xx or 408 response it is retried once after 200 ms. If there is more than one batch (up to 50 events or 200 KB each), they are sent in parallel. The queue holds up to 1000 events; when it is full the oldest are dropped, and with `debug: true` a warning is printed once per fill.

Options: `key`, `host`, `appVersion` and `debug` mean the same as in the browser. `timeoutMs` exists only on the server; the browser waits up to 10 seconds per attempt and this cannot be changed. `actor: 'system'` marks events that no person did directly (scheduled jobs, webhooks); the default is `'user'`.

### Retrying without duplicates

<!-- example: examples/node.ts#retry -->
```ts
// a retry of the same invoice sends the same id and ts, so it is not counted twice
atalvik.track({
  name: 'invoice_paid',
  id: `invoice_paid_${invoice.id}`,
  ts: new Date(invoice.paidAt),
  userId: invoice.userId,
  actor: 'system',
})
```

If the module is not given an `id`, it generates a new UUID for every event. If your function is retried and records the same fact again, Atalvik would count it twice. Pass an `id` derived from the fact itself (the invoice or order identifier) and, if the fact already happened, its `ts`. Atalvik deduplicates by `id`. The service rejects events that are more than 72 hours old or dated in the future, so a very late retry with the original `ts` can be rejected (it shows up in `rejected`). The `id` can be up to 128 characters and cannot contain `@`; if it is not valid, it is replaced with a UUID.

## Registered events and properties

Event and property names are registered in Atalvik's catalog. The server ignores what is not registered. An unregistered property is removed and the event is kept. An unregistered event is not stored, although its name is counted so it can be registered. What came before the registration is not recovered. The server answers unregistered events as rejected, and `flush()` counts them in `rejected`.

`page_viewed` and `session_started` are automatic in the browser and reserved: `track` ignores them, in both packages.

## Limits

- Event and property names: `^[a-z][a-z0-9_]{0,63}$`. An event with another name is ignored; a property with another name is removed.
- Up to 20 properties per event; the rest are dropped.
- Values: text of up to 200 characters (the excess is cut), a finite number, or a boolean. Other values are removed.
- Text that looks like an email address (also written with `%40`) or a JWT is removed. This is a safety net, not a guarantee: it does not recognize all personal data. Do not send personal data in properties, identifiers or account names.
- Identifiers (`userId`, `accountId`, `id`): up to 128 characters, no `@`, not empty. A finite number is converted to text.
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
| `accountName` | With the first event after `setAccount()` | If you give `accountId` | Account name. |
| `anonymousId` | While there is no `userId` | No | Random browser UUID. |
| `idMode` | With `anonymousId` | No | `stored` if the identifier is stored in the browser, `memory` if it lasts one page load. |
| `sessionId` | Yes | No | UUID of the current session. |
| `path` | Yes, on every event | No | The `routePattern` pattern; without it, the real path without query or hash and with segments that look like identifiers replaced by `:id`. |
| `props` | If you give them | If you give them | Properties that passed the limits. |
| `appVersion` | If you set the option | If you set the option | Your application's version. |

Each request adds `v` (the format version, 1), `sentAt` (the send time) and the key: in the body from the browser, in the `Authorization` header from the server.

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

Ad and tracking blockers, and some corporate networks, can block browser requests, and the module has no way of knowing. Send the events you cannot afford to lose (payments, sign-ups, any figure that carries money or decisions) from the server with `@atalvik/node`, and use the browser for navigation and interface usage.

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
