# Atalvik para JavaScript

[English](README.en.md)

> **Versión previa (0.1.0).** El servicio de Atalvik todavía no está abierto al público. Para enviar eventos hace falta una llave, y por ahora no hay registro público para obtenerla. Sin llave, los paquetes no hacen nada.

Dos paquetes pequeños que envían eventos de uso a Atalvik: qué pantallas y funciones usa la gente de tu producto.

| Paquete | Dónde corre | Requisitos |
| --- | --- | --- |
| `@atalvik/web` | Navegador | Navegador con `fetch` y `crypto.randomUUID`, que solo existe en contextos seguros (HTTPS o `localhost`). Pesa menos de 5 KB comprimido con gzip. |
| `@atalvik/node` | Servidor, funciones Lambda | Node.js 20 o superior. |

Ninguno tiene dependencias en ejecución ni scripts de instalación. Incluyen tipos de TypeScript y se publican para ESM y CommonJS.

## Instalación

```sh
npm install @atalvik/web
npm install @atalvik/node
```

Instala solo el que necesites. También funcionan `pnpm add` y `yarn add`.

## Llaves

| Llave | Empieza con | Dónde va |
| --- | --- | --- |
| Pública | `atk_pub_` | En el navegador. Cualquiera que abra tu página puede verla; está pensada solo para enviar eventos. |
| Secreta | `atk_sec_` | Solo en el servidor, leída de una variable de entorno. Nunca en el código, en el repositorio ni en un paquete que llegue al navegador. |

Cada paquete rechaza la llave del otro tipo: `@atalvik/web` ignora una llave secreta y `@atalvik/node` ignora una pública. Con `debug: true` lo avisa en la consola.

## Navegador

### Ejemplo mínimo

<!-- example: examples/web.ts#minimal -->
```ts
import { createAtalvik } from '@atalvik/web'

export const atalvik = createAtalvik({ key: 'atk_pub_your_key', site: 'public' })

atalvik.track('quote_requested', { plan: 'pro', seats: 5 })
```

Con las opciones por omisión, el módulo registra `session_started` y un `page_viewed` en la carga de la página y en cada cambio de ruta (`pushState`, `replaceState` y el botón de retroceso). Los eventos se envían en lotes: 5 segundos después de que llega el primero en espera, o en cuanto hay 20. Al cerrar u ocultar la página se intenta enviar los pendientes más antiguos, hasta 60 KB, con una sola petición `keepalive` por lote y sin reintentos. Si un envío falla por un error de red o del servidor, se reintenta hasta 3 veces con esperas de 1, 4 y 16 segundos; cada intento espera hasta 10 segundos.

La cola del navegador guarda hasta 200 eventos; si se llena, se descartan los más antiguos. Los eventos de un envío que falla en el último reintento se pierden: no se guardan para otra ocasión.

Llamar `createAtalvik` otra vez con la misma llave y el mismo `host` (por ejemplo, con la recarga en caliente o `React.StrictMode`) devuelve el mismo cliente: no se duplican vistas ni escuchas.

`createAtalvik` no falla en el servidor: sin `window` devuelve un cliente que no hace nada, así que puedes llamarlo en código que también se renderiza en el servidor.

Opciones:

| Opción | Por omisión | Qué hace |
| --- | --- | --- |
| `key` | | Llave pública. |
| `site` | `'public'` | `'public'` o `'app'`. Ver la sección siguiente. |
| `consent` | `false` | Si la persona ya aceptó que se guarde un identificador en su navegador. Solo importa con `site: 'public'`. |
| `appVersion` | | Versión de tu aplicación, hasta 64 caracteres; pasa por el mismo filtro de texto que las propiedades. Se agrega a cada evento. |
| `host` | `https://in.atalvik.com` | Destino de los eventos. |
| `autoPageViews` | `true` | Con `false` no se registran vistas automáticas; llama a `atalvik.page()` tú mismo. |
| `routePattern` | | Función que devuelve el patrón de la ruta actual. Ver más abajo. |
| `debug` | `false` | Escribe avisos con `console.warn`. Nunca incluyen la llave ni datos de eventos. |

### Sitio público y aplicación

`site` decide qué se guarda en el navegador de la persona.

| | `'public'` | `'app'` |
| --- | --- | --- |
| Para | Sitios abiertos: la gente que llega es anónima. | Sistemas con inicio de sesión. |
| Sin consentimiento | El identificador anónimo vive solo en memoria y dura una carga de página. No se escribe nada en el navegador. | Siempre se guarda. |
| Con consentimiento | El identificador anónimo y la sesión se guardan en `localStorage` (`atalvik_anon` y `atalvik_session`). | Igual. |
| Señales "No rastrear" y Control Global de Privacidad | Si el navegador las envía al crear el cliente, el módulo no hace nada. | No se aplican. |
| `identify()` | Solo afecta a los eventos posteriores. | También asigna el usuario a los eventos que seguían en espera. |

En ambos casos solo se usa `localStorage`: no hay cookies, y los envíos van sin credenciales. Si `localStorage` está bloqueado o lleno, el módulo sigue funcionando en memoria. La sesión termina tras 30 minutos sin actividad.

Con `site: 'app'`, quien opera el sistema es responsable de avisar a sus usuarios y empleados de que se mide el uso.

### Consentimiento en un sitio público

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

Cuando había consentimiento vigente (`consent: true` o un `setConsent(true)` anterior), `setConsent(false)`:

- borra el identificador y la sesión guardados y genera un identificador nuevo en memoria;
- descarta toda la cola de eventos, también los identificados con `identify()`, porque llevan la sesión guardada;
- detiene los reintentos de los envíos en curso y no inicia los lotes que faltaban de ese envío;
- hace que el cierre de la página no reenvíe nada de lo anterior.

Una petición que ya salió hacia la red no se puede recuperar. Los eventos que registres después se envían normalmente, con el identificador en memoria. Sin consentimiento vigente, `setConsent(false)` no descarta nada, y con `site: 'app'` no cambia nada.

### Identificar usuarios y cuentas

<!-- example: examples/web.ts#identify -->
```ts
// after sign-in: your internal ids, never an email address
atalvik.identify(user.id)
atalvik.setAccount(account.id, account.name)
```

Usa el identificador interno de tu sistema, nunca un correo ni otro dato personal. Un identificador que contenga `@`, esté vacío o pase de 128 caracteres se ignora; el módulo no reconoce un correo escrito de otra forma. Cuando hay `userId`, los eventos ya no llevan identificador anónimo.

`accountName` se envía con el primer evento posterior a `setAccount`, no con todos.

### Cerrar sesión

<!-- example: examples/web.ts#sign-out -->
```ts
export function onSignOut() {
  atalvik.reset()
}
```

Llama a `reset()` al cerrar sesión. Olvida el usuario y la cuenta, termina la sesión y genera un identificador anónimo nuevo. Sin esto, los eventos posteriores siguen llevando el usuario y la cuenta anteriores, y, si el identificador anónimo se guarda en el navegador, sigue siendo el mismo para la siguiente persona que lo use. Los eventos que ya estaban en espera se envían con los datos que tenían.

### Patrón de ruta

Todos los eventos del navegador, las vistas y los de `track`, llevan la ruta en `path`, sin parámetros de consulta ni ancla. Con `routePattern` envías el patrón de tu router (`/users/:id`); si no lo das, o si la función devuelve `undefined` o lanza un error, se usa la ruta real. En los dos casos el módulo quita la consulta y el ancla, y reemplaza por `:id` los segmentos formados solo por dígitos, los de más de 24 caracteres y los que contengan `@`. Un parámetro opcional como `:lang?` se conserva como `:lang`.

El módulo llama a `routePattern` poco después de cada cambio de URL, así que los ejemplos comparan `window.location.pathname` contra las rutas de la aplicación, sin depender del estado interno del router.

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

**React Router 7** (`createBrowserRouter` con un arreglo de rutas)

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

TanStack Router escribe los parámetros como `$userId`, así que los patrones llegan como `/users/$userId`.

Si la aplicación se sirve bajo un prefijo, `window.location.pathname` lo incluye: en React Router 5 y en TanStack Router quítaselo antes de comparar (con `basepath`, `router.matchRoutes` espera la ruta sin él), y en React Router 7 pásalo como tercer argumento, `matchRoutes(routes, pathname, basename)`.

## Servidor

### Función Lambda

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

Crea el cliente fuera del manejador para reutilizarlo entre invocaciones. `track` solo encola; no envía nada hasta `flush()`. Espera `await atalvik.flush()` antes de responder: una función Lambda puede congelarse en cuanto responde, y lo que siga en la cola se perdería.

`flush()` nunca lanza ni rechaza. Devuelve cuántos eventos tuvo cada destino:

| Campo | Significado |
| --- | --- |
| `accepted` | Eventos que el servidor aceptó. |
| `rejected` | Eventos que el servidor contestó que no aceptaba, por ejemplo uno que no está en el catálogo. |
| `failed` | Eventos que no se pudieron entregar y se descartaron: error de red, tiempo agotado, respuesta de error o un evento que no se pudo medir para armar el lote. |

Los eventos fallidos no se vuelven a intentar en el siguiente `flush()`. Cada intento espera hasta `timeoutMs` (3000 ms por omisión). Ante un error de red, un tiempo agotado o una respuesta 5xx o 408 se reintenta una vez tras 200 ms. Si hay más de un lote (hasta 50 eventos o 200 KB cada uno), se envían en paralelo. La cola guarda hasta 1000 eventos; al llenarse se descartan los más antiguos, y con `debug: true` se avisa una vez por cada llenado.

Opciones: `key`, `host`, `appVersion` y `debug` significan lo mismo que en el navegador. `timeoutMs` solo existe en el servidor; el navegador espera hasta 10 segundos por intento y no se puede cambiar. Con `actor: 'system'` marcas los eventos que no hizo una persona directamente (tareas programadas, webhooks); por omisión es `'user'`.

### Reintentos sin duplicar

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

Si el módulo no recibe `id`, genera un UUID nuevo para cada evento. Si tu función se reintenta y vuelve a registrar el mismo hecho, Atalvik lo contaría dos veces. Pasa un `id` que salga del hecho mismo (el identificador de la factura, del pedido) y, si el hecho ya ocurrió, su `ts`. Atalvik deduplica por `id`. El servicio rechaza los eventos con más de 72 horas de antigüedad o con fecha futura, así que un reintento muy tardío con el `ts` original puede ser rechazado (aparece en `rejected`). El `id` admite hasta 128 caracteres y no puede contener `@`; si no es válido, se reemplaza por un UUID.

## Eventos y propiedades registrados

Los nombres de eventos y de propiedades se registran en el catálogo de Atalvik. El servidor ignora lo que no esté registrado. Una propiedad sin registrar se elimina y el evento se conserva. Un evento sin registrar no se guarda, aunque se cuenta su nombre para poder registrarlo. Lo anterior al registro no se recupera. El servidor contesta los eventos sin registrar como rechazados, y `flush()` los cuenta en `rejected`.

`page_viewed` y `session_started` son automáticos en el navegador y están reservados: `track` los ignora, en ambos paquetes.

## Límites

- Nombres de evento y de propiedad: `^[a-z][a-z0-9_]{0,63}$`. Un evento con otro nombre se ignora; una propiedad con otro nombre se elimina.
- Hasta 20 propiedades por evento; las demás se descartan.
- Valores: texto de hasta 200 caracteres (lo que sobra se corta), número finito o booleano. Otros valores se eliminan.
- Un texto que parezca un correo (también escrito con `%40`) o un JWT se elimina. Es una red de seguridad, no una garantía: no reconoce todos los datos personales. No envíes datos personales en propiedades, identificadores ni nombres de cuenta.
- Identificadores (`userId`, `accountId`, `id`): hasta 128 caracteres, sin `@`, no vacíos. Un número finito se convierte en texto.
- Una petición lleva hasta 50 eventos y 200 KB (bytes UTF-8). Los lotes más grandes se dividen.

Lo que no cumple un límite se corrige o se descarta sin lanzar errores.

## Qué se envía

Cada evento tiene estos campos:

| Campo | Navegador | Servidor | Contenido |
| --- | --- | --- | --- |
| `id` | Sí | Sí | UUID del evento. En el servidor puedes darlo tú. |
| `name` | Sí | Sí | Nombre del evento. |
| `ts` | Sí | Sí | Momento del evento, en ISO 8601 UTC. En el servidor puedes darlo tú. |
| `actor` | Sí (`user`) | Sí | `user` o `system`. |
| `userId` | Después de `identify()` | Si lo das | Tu identificador interno del usuario. |
| `accountId` | Después de `setAccount()` | Si lo das | Tu identificador interno de la cuenta. |
| `accountName` | Con el primer evento tras `setAccount()` | Si das `accountId` | Nombre de la cuenta. |
| `anonymousId` | Mientras no haya `userId` | No | UUID aleatorio del navegador. |
| `idMode` | Con `anonymousId` | No | `stored` si el identificador se guarda en el navegador, `memory` si dura una carga de página. |
| `sessionId` | Sí | No | UUID de la sesión actual. |
| `path` | Sí, en todos | No | El patrón de `routePattern`; sin él, la ruta real sin consulta ni ancla y con los segmentos que parecen identificadores reemplazados por `:id`. |
| `props` | Si las das | Si las das | Propiedades que pasaron los límites. |
| `appVersion` | Si das la opción | Si das la opción | Versión de tu aplicación. |

Cada petición agrega `v` (versión del formato, 1), `sentAt` (la hora de envío) y la llave: en el cuerpo si es del navegador, en el encabezado `Authorization` si es del servidor.

## Qué nunca se envía

- Parámetros de consulta y ancla de la URL: solo se lee la ruta. El navegador tampoco envía el encabezado `Referer` (las peticiones usan `referrerPolicy: 'no-referrer'`), aunque la página declare una política más abierta.
- Contenido de formularios, texto, título o referente de la página: el módulo no los lee.
- Cookies: las peticiones del navegador van sin credenciales.
- La llave secreta desde el navegador, y la llave o los datos de un evento en la consola, ni siquiera con `debug: true`.

Además, el módulo descarta los identificadores con `@`, un segmento de ruta con `@` (se reemplaza por `:id`), y los valores de texto que parezcan un correo o un JWT, en propiedades, nombres de cuenta y `appVersion`. Es una red de seguridad que no reconoce todos los datos personales: no envíes datos personales.

## Qué ve el servidor además del evento

Toda petición HTTP deja ver a quien la recibe la dirección IP de quien la envía y los encabezados estándar del navegador, como `User-Agent` y `Origin`. No forman parte del evento y el módulo no puede evitarlos. Qué hace el servicio con ellos no lo define este código.

## Sin llave

Sin una llave del tipo correcto, los paquetes no hacen nada: `track` no registra, `flush()` termina de inmediato y no se abre ninguna conexión. En el servidor `flush()` devuelve `{ accepted: 0, rejected: 0, failed: 0 }`. No se lanza ningún error, así que una variable de entorno que falte no rompe la aplicación. Con `debug: true` se imprime un aviso.

Un navegador sin `fetch` o sin `crypto.randomUUID` tampoco envía nada. `crypto.randomUUID` solo existe en contextos seguros, así que una página en HTTP plano, salvo `localhost`, no mide nada.

## Bloqueadores de anuncios

Los bloqueadores de anuncios y de rastreo, y algunas redes corporativas, pueden bloquear las peticiones del navegador, y el módulo no tiene forma de saberlo. Los eventos que no puedes perder (cobros, altas, cualquier cifra que lleve dinero o decisiones) envíalos desde el servidor con `@atalvik/node`, y usa el navegador para la navegación y el uso de la interfaz.

## Desarrollo

Requiere Node.js 22.18 o superior y pnpm.

```sh
pnpm install --frozen-lockfile
pnpm build           # compila los paquetes y copia LICENSE a cada uno
pnpm typecheck       # incluye los ejemplos de examples/
pnpm test
pnpm test:e2e        # Playwright con Chromium
pnpm size
pnpm check:docs      # los bloques de código de los README son idénticos a examples/
pnpm check:package   # empaqueta, instala y compila lo que se publicaría
```

Los ejemplos de este README viven en `examples/` y se compilan con el resto del código. `scripts/check-docs.mjs` verifica que cada bloque `ts` sea idéntico a su archivo.

## Seguridad

Para reportar una vulnerabilidad, consulta [SECURITY.md](SECURITY.md).

## Licencia

[MIT](LICENSE)
