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
