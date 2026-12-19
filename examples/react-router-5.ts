import { createAtalvik } from '@atalvik/web'
import { matchPath } from 'react-router-dom'

// the path of each <Route> in your app
const patterns = ['/users/:id/edit', '/users/:id', '/']

createAtalvik({
  key: 'atk_pub_your_key',
  routePattern: () =>
    patterns.find((path) => matchPath(window.location.pathname, { path, exact: true })),
})
