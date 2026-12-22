// Minimal declarations of the router functions the examples call, copied from each router's own types.
// The routers are not installed here: the examples only need to compile against these shapes.

declare module 'react-router-dom' {
  // react-router-dom 5
  export function matchPath(
    pathname: string,
    props: { path?: string | string[]; exact?: boolean; strict?: boolean; sensitive?: boolean },
  ): { params: Record<string, string>; isExact: boolean; path: string; url: string } | null
}

declare module 'react-router' {
  // react-router 7
  export interface RouteObject {
    path?: string
    index?: boolean
    children?: RouteObject[]
  }
  export function matchRoutes(
    routes: RouteObject[],
    location: string,
    basename?: string,
  ): { route: RouteObject }[] | null
}

declare module '@tanstack/react-router' {
  // @tanstack/react-router 1
  export const rootRouteId: '__root__'
}
