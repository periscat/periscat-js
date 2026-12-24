# Periscat para JavaScript

[English](README.en.md)

> **Versión previa (0.1.0).** El servicio de Periscat todavía no está abierto al público. Para enviar eventos hace falta una llave, y por ahora no hay registro público para obtenerla. Sin llave, los paquetes no hacen nada.

Dos paquetes pequeños que envían eventos de uso a Periscat: qué pantallas y funciones usa la gente de tu producto.

| Paquete | Dónde corre | Requisitos |
| --- | --- | --- |
| `@periscat/web` | Navegador | Navegador con `fetch` y `crypto.randomUUID`, que solo existe en contextos seguros (HTTPS o `localhost`). Pesa menos de 5 KB comprimido con gzip. |
| `@periscat/node` | Servidores y funciones serverless | Node.js 20 o superior. |

Ninguno tiene dependencias en ejecución ni scripts de instalación. Incluyen tipos de TypeScript y se publican para ESM y CommonJS.

## Instalación

```sh
npm install @periscat/web
npm install @periscat/node
```

Instala solo el que necesites. También funcionan `pnpm add` y `yarn add`.

## Llaves

| Llave | Empieza con | Dónde va |
| --- | --- | --- |
| Pública | `psc_pub_` | En el navegador. Cualquiera que abra tu página puede verla; está pensada solo para enviar eventos. |
| Secreta | `psc_sec_` | Solo en el servidor, leída de una variable de entorno. Nunca en el código, en el repositorio ni en un paquete que llegue al navegador. |

Cada paquete rechaza la llave del otro tipo: `@periscat/web` ignora una llave secreta y `@periscat/node` ignora una pública. Con `debug: true` lo avisa en la consola.

## Navegador

### Ejemplo mínimo

<!-- example: examples/web.ts#minimal -->
```ts
import { createPeriscat } from '@periscat/web'

export const periscat = createPeriscat({ key: 'psc_pub_your_key', site: 'public' })

periscat.track('quote_requested', { plan: 'pro', seats: 5 })
```

Con las opciones por omisión, el módulo registra `session_started` y un `page_viewed` en la carga de la página y en cada cambio de ruta (`pushState`, `replaceState` y el botón de retroceso). Los eventos se envían en lotes: 5 segundos después de que llega el primero en espera, o en cuanto hay 20. Al cerrar u ocultar la página se intenta enviar los pendientes más antiguos, hasta 60 KB, con una sola petición `keepalive` por lote y sin reintentos. Si un envío falla por un error de red o del servidor, se reintenta hasta 3 veces, con una espera al azar de hasta 1, 4 y 16 segundos; cada intento espera hasta 10 segundos.

La cola del navegador guarda hasta 200 eventos; si se llena, se descartan los más antiguos. Los eventos de un envío que falla en el último reintento se pierden: no se guardan para otra ocasión.

Si el servicio rechaza la llave (401 o 403), el cliente deja de enviar hasta que se recargue la página: descarta la cola y no registra más eventos. Si responde 429, los eventos se quedan en la cola (con el mismo límite de 200) y no sale ninguna petición hasta que pase la espera: la que indique `Retry-After` más hasta 1 segundo, o, sin ese encabezado, 5 segundos más una al azar que crece al doble en cada 429 seguido (así un 429 nunca hace que se envíe más seguido que de costumbre). La espera nunca pasa de unos 5 minutos. Mientras dura, `flush()` termina sin enviar y el envío al salir de la página no se hace. Si el 429 responde justamente a ese envío de salida, esos eventos se pierden.

El servicio también puede mandar órdenes en el cuerpo de cualquier respuesta, con el campo `control`. Con `stop: true` el cliente hace lo mismo que ante un 401. Con `minIntervalSeconds` espera desde entonces al menos ese tiempo entre una petición y la siguiente (se ajusta a un valor de 5 a 3600 segundos): sale un lote de hasta 50 eventos por intervalo y los demás esperan en la cola, con el mismo límite de 200. Dentro del intervalo, `flush()` no manda nada, pero al ocultar o cerrar la página sí sale un lote de hasta 50 eventos aunque el intervalo no haya pasado (no durante la espera de un 429); lo que exceda ese lote se queda en la cola y se pierde si la página se cierra. Un cuerpo ausente o mal formado se ignora.

Llamar `createPeriscat` otra vez con la misma llave y el mismo `host` (por ejemplo, con la recarga en caliente o `React.StrictMode`) devuelve el mismo cliente: no se duplican vistas ni escuchas.

`createPeriscat` no falla en el servidor: sin `window` devuelve un cliente que no hace nada, así que puedes llamarlo en código que también se renderiza en el servidor.

Opciones:

| Opción | Por omisión | Qué hace |
| --- | --- | --- |
| `key` | | Llave pública. |
| `site` | `'public'` | `'public'` o `'app'`. Ver la sección siguiente. |
| `consent` | sin definir | Si la persona aceptó (`true`), rechazó (`false`) o todavía no se sabe (sin definir) que se guarde un identificador en su navegador. Solo importa con `site: 'public'`. Ver más abajo. |
| `appVersion` | | Versión de tu aplicación, hasta 64 caracteres; pasa por el mismo filtro de texto que las propiedades. Se agrega a cada evento. |
| `host` | `https://in.periscat.com` | Destino de los eventos. |
| `autoPageViews` | `true` | Con `false` no se registran vistas automáticas; llama a `periscat.page()` tú mismo. |
| `routePattern` | | Función que devuelve el patrón de la ruta actual. Ver más abajo. |
| `debug` | `false` | Escribe avisos con `console.warn`. Nunca incluyen la llave ni datos de eventos. |

### Sitio público y aplicación

`site` decide qué se guarda en el navegador de la persona.

| | `'public'` | `'app'` |
| --- | --- | --- |
| Para | Sitios abiertos: la gente que llega es anónima. | Sistemas con inicio de sesión. |
| Sin consentimiento (`consent` sin definir o `false`) | El identificador anónimo vive solo en memoria y dura una carga de página. No se escribe nada en el navegador. | Siempre se guarda. |
| Con consentimiento | El identificador anónimo y la sesión se guardan en `localStorage` (`periscat_anon` y `periscat_session`). | Igual. |
| Señales "No rastrear" y Control Global de Privacidad | Si el navegador las envía al crear el cliente, el módulo no hace nada. | No se aplican. |
| `identify()` | Solo afecta a los eventos posteriores. | También asigna el usuario a los eventos que seguían en espera. |

En ambos casos solo se usa `localStorage`: no hay cookies, y los envíos van sin credenciales. Si `localStorage` está bloqueado o lleno, el módulo sigue funcionando en memoria. La sesión termina tras 30 minutos sin actividad.

Con `site: 'app'`, quien opera el sistema es responsable de avisar a sus usuarios y empleados de que se mide el uso.

### Consentimiento en un sitio público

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

Si omites `consent`, significa "todavía no se sabe": el módulo trabaja en memoria y no lee, usa, escribe ni borra nada en `localStorage`, ni siquiera lo que haya guardado una visita anterior, con una excepción: `reset()` sí lo borra (ver [Cerrar sesión](#cerrar-sesión)). Fuera de eso, solo un `consent: false` explícito o un `setConsent(false)` borran las claves `periscat_anon` y `periscat_session` (con `setConsent(false)` también cuando no se sabía). `setConsent(true)` empieza a usar el almacenamiento y, si ya hay un identificador guardado, lo adopta junto con su sesión si sigue activa.

### Banner de consentimiento asíncrono

<!-- example: examples/web-consent.ts#consent-async -->
```ts
const later = createPeriscat({ key: 'psc_pub_your_key', site: 'public' }) // consent omitted: not known yet

// the banner answers some time later (or the visitor never answers)
void bannerAnswer().then((accepted) => later.setConsent(accepted))
```

Mientras el banner no responde, los eventos salen con identificador en memoria (`idMode: 'memory'`). Si dos pestañas o cargas distintas aceptan después, las dos terminan con el mismo identificador y la misma sesión. Los eventos que ya estaban en la cola antes de la respuesta conservan el identificador en memoria con el que se crearon.

### Retirar el consentimiento

Cuando había consentimiento vigente (`consent: true` o un `setConsent(true)` anterior), `setConsent(false)`:

- borra el identificador y la sesión guardados y genera un identificador nuevo en memoria;
- descarta toda la cola de eventos, también los identificados con `identify()`, porque llevan la sesión guardada;
- detiene los reintentos de los envíos en curso y no inicia los lotes que faltaban de ese envío;
- hace que el cierre de la página no reenvíe nada de lo anterior.

Una petición que ya salió hacia la red no se puede recuperar. Los eventos que registres después se envían normalmente, con el identificador en memoria. Sin consentimiento vigente, `setConsent(false)` no descarta nada (pero borra las claves), y con `site: 'app'` no cambia nada.

Después de retirar el consentimiento, los eventos posteriores a `identify()` siguen llevando `userId` hasta que llames a `reset()`: el retiro borra el almacenamiento, no el usuario que tu aplicación declaró.

### Varias pestañas

Antes de cada evento, si este cliente guardó con éxito su identificador anónimo, lo compara con el almacenamiento (una lectura de `localStorage` más por evento, además de la que ya hace para la sesión):

- Si falta en un sitio público, otra pestaña retiró el consentimiento (o llamó a `reset()` sin conocerlo): esta pestaña hace lo mismo que con `setConsent(false)` (memoria, identificador y sesión nuevos, cola descartada, reintentos cancelados) y no vuelve a escribir sus valores anteriores.
- Si falta en `site: 'app'`, alguien lo borró: se crea y se guarda un identificador y una sesión nuevos.
- Si es distinto (otra pestaña llamó a `reset()`), se adopta junto con la sesión guardada y nunca se reescribe la sesión anterior. Así, tras un `reset()` en la pestaña A, la persona 2 que inicia sesión no recibe el `sessionId` de la persona 1.

Un almacenamiento que se puede leer pero no escribir, o que lanza errores, no se toma por un retiro ni crea una sesión nueva por evento. La otra pestaña conserva su `userId` en memoria hasta que tu aplicación llame a `reset()` o `identify()` en ella: el módulo no puede saber desde el almacenamiento quién inició sesión.

### Identificar usuarios y cuentas

<!-- example: examples/web-identify.ts#identify -->
```ts
const periscat = createPeriscat({ key: 'psc_pub_your_key', site: 'app' })

// after sign-in: your internal ids, never an email address
periscat.identify(user.id) // before setAccount: a different user also clears the previous account
periscat.setAccount(account.id, account.name)
```

Usa el identificador interno de tu sistema, nunca un correo ni otro dato personal. Un identificador que contenga `@` o `%40`, esté vacío o pase de 128 caracteres se ignora (con `debug: true` se avisa, sin mostrar el valor); el módulo no reconoce un correo escrito de otra forma. Un `identify()` con un identificador inválido olvida al usuario anterior igual que `reset()`, para que los eventos posteriores nunca salgan a nombre de la persona equivocada, y un `setAccount()` con un identificador inválido olvida la cuenta. Cuando hay `userId`, los eventos ya no llevan identificador anónimo.

Cambiar de usuario sin llamar a `reset()` también borra la cuenta: llama a `identify()` antes de `setAccount()`. Si la persona 1 nunca cierra sesión y la persona 2 inicia sesión en el mismo navegador en menos de 30 minutos, comparten sesión: llama a `reset()` al cerrar sesión.

`accountName` se envía con el primer evento que recibe el `accountId` después de `setAccount` (en `site: 'app'`, puede ser un evento que ya estaba en espera), no con todos. Si un retiro de consentimiento descarta ese evento, el nombre queda pendiente otra vez.

**En un sitio público**, `identify()` solo afecta a los eventos posteriores. La primera vista se registra un instante después de crear el cliente, así que para que cuente a nombre del usuario, `identify()` debe ejecutarse de forma síncrona justo después de `createPeriscat`:

<!-- example: examples/web-identify.ts#public-identify -->
```ts
const visits = createPeriscat({ key: 'psc_pub_your_key', site: 'public', consent: bannerAccepted() })
visits.identify(user.id) // in the same tick: the first view is recorded a moment later
```

Si a la persona se la conoce más tarde, esa vista cuenta como de un visitante anónimo. Por eso los ejemplos de identificación usan `site: 'app'`.

### Cerrar sesión

<!-- example: examples/web.ts#sign-out -->
```ts
export function onSignOut() {
  periscat.reset()
}
```

Llama a `reset()` al cerrar sesión. Olvida el usuario y la cuenta, termina la sesión y genera un identificador anónimo nuevo. Sin esto, los eventos posteriores siguen llevando el usuario y la cuenta anteriores, y, si el identificador anónimo se guarda en el navegador, sigue siendo el mismo para la siguiente persona que lo use. Los eventos que ya estaban en espera se envían con los datos que tenían.

En un sitio público, si llamas a `reset()` cuando todavía no se conoce el consentimiento (`consent` sin indicar y sin `setConsent`), se borran `periscat_anon` y `periscat_session` (solo se borran: no se leen ni se escriben), para que la siguiente persona no reciba el identificador ni la sesión de la anterior, ni siquiera tras redirigir o recargar. Dos consecuencias: otra pestaña que sí tenga consentimiento ve que falta el identificador y lo toma como un retiro (pasa a memoria y descarta su cola); y si llamas a `reset()` sin que nadie haya cerrado sesión, un visitante que regresa contará como nuevo.

No esperes el `flush()` del navegador antes de una redirección de cierre de sesión: con el servicio caído puede tardar más de un minuto (hasta 4 intentos de 10 segundos y esperas de hasta 1, 4 y 16 segundos). Llama a `reset()` y redirige; lo pendiente se intenta enviar al salir de la página.

### Patrón de ruta

Todos los eventos del navegador, las vistas y los de `track`, llevan la ruta en `path`, sin parámetros de consulta ni ancla. Con `routePattern` (o con `periscat.page('/users/:id')`) envías el patrón de tu router (`/users/:id`); si no lo das, o si la función devuelve `undefined` o lanza un error, se usa la ruta real. En los dos casos el módulo quita la consulta y el ancla, y reemplaza por `:id` los segmentos formados solo por dígitos, los UUID y los que contengan `@` o `%40`. En la ruta real también se reemplazan los segmentos de más de 24 caracteres; en un patrón que tú das se conservan, salvo que el segmento tenga más de 24 caracteres y algún dígito. Un parámetro opcional como `:lang?` se conserva como `:lang`.

Una vista no se repite si la ruta real y el patrón son los mismos que los de la vista anterior; si cambia cualquiera de los dos, es otra vista (`page('/a')` y luego `page('/b')` en la misma URL son dos). Una página que el navegador restaura desde su caché de retroceso (`pageshow` con `persisted`) cuenta como vista aunque la ruta no haya cambiado. Con `autoPageViews: false` no se cuenta ninguna vista automática.

Si llamas otra vez a `createPeriscat` con la misma llave y `host` pero con otras opciones (`site`, `consent`, `appVersion`, `autoPageViews` o `routePattern`), se devuelve el primer cliente y las opciones nuevas se ignoran; con `debug: true` se avisa.

El módulo llama a `routePattern` poco después de cada cambio de URL, así que los ejemplos comparan `window.location.pathname` contra las rutas de la aplicación, sin depender del estado interno del router. Los ejemplos de routers usan `site: 'app'`, que es lo habitual en una aplicación con inicio de sesión; en un sitio público, déjalo en `'public'`.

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

**React Router 7** (`createBrowserRouter` con un arreglo de rutas)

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

TanStack Router escribe los parámetros como `$userId`, así que los patrones llegan como `/users/$userId`.

Si la aplicación se sirve bajo un prefijo, `window.location.pathname` lo incluye: en React Router 5 y en TanStack Router quítaselo antes de comparar (con `basepath`, `router.matchRoutes` espera la ruta sin él), y en React Router 7 pásalo como tercer argumento, `matchRoutes(routes, pathname, basename)`.

**Router con ancla (hash)**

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

Con un router de ancla (`/#/ventas/1`) el módulo nunca lee el ancla: la ruta real es siempre la misma, así que hace falta `routePattern` (o `page()` con el patrón) para distinguir las pantallas. Los cambios de ancla disparan las vistas automáticas (probado en Chromium); cada pantalla con un patrón distinto cuenta como vista. Dos visitas seguidas al mismo patrón (`#/ventas/1` y luego `#/ventas/2`) cuentan como una sola, porque el módulo solo compara la ruta real y el patrón.

### Política de seguridad de contenido (CSP)

Si tu página define `Content-Security-Policy`, permite el destino de los eventos en `connect-src`, por ejemplo `connect-src 'self' https://in.periscat.com` (o tu `host`). Si no, el navegador bloquea los envíos.

## Servidor

### Función serverless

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

Crea el cliente fuera del manejador para reutilizarlo entre invocaciones. `track` solo encola; no envía nada hasta `flush()`. Espera `await periscat.flush()` antes de responder: una función serverless puede congelarse en cuanto responde, y lo que siga en la cola se perdería.

`flush()` nunca lanza ni rechaza. Devuelve cuántos eventos tuvo cada destino:

| Campo | Significado |
| --- | --- |
| `accepted` | Eventos que el servidor aceptó. |
| `rejected` | Eventos que el servidor contestó que no aceptaba, por ejemplo uno que no está en el catálogo. |
| `failed` | Eventos que no se pudieron entregar y se descartaron: error de red, tiempo agotado, respuesta de error distinta de 429 o un evento que no se pudo medir para armar el lote. |

Los eventos fallidos no se vuelven a intentar en el siguiente `flush()`. `timeoutMs` (2000 ms por omisión) es el tiempo total de un `flush()`: incluye el primer intento, la espera (al azar, de hasta 200 ms) y el reintento. Ante un error de red, una respuesta 5xx o una 408 se reintenta una vez tras esa espera, solo si queda tiempo dentro de ese total. Si hay más de un lote (hasta 50 eventos o 200 KB cada uno), se envían en paralelo y comparten ese tiempo. Después de un `flush()` normal con eventos fallidos, durante los siguientes 30 segundos cada `flush()` hace un solo intento de a lo sumo 500 ms, sin reintento. Los fallos dentro de ese estado no alargan los 30 segundos: al cumplirse, el siguiente `flush()` vuelve a tener todo el tiempo, así que un servicio lento pero sano se recupera. Un `flush()` en que todo se entrega termina ese estado antes. La cola guarda hasta 1000 eventos; al llenarse se descartan los más antiguos, y con `debug: true` se avisa una vez por cada llenado.

**Peor caso con el servicio caído:** el primer `flush()` tarda hasta `timeoutMs` (2 segundos por omisión) y los siguientes, hasta 500 ms durante 30 segundos. Mientras el servicio siga caído, una vez cada 30 segundos vuelve a haber un `flush()` que tarda hasta `timeoutMs` completo. Mantén `timeoutMs` y el tiempo que tu función dedica a `flush()` por debajo del tiempo límite de la función, con margen para lo que haga después del `flush()`.

Opciones: `key`, `host`, `appVersion` y `debug` significan lo mismo que en el navegador. `timeoutMs` solo existe en el servidor; el navegador espera hasta 10 segundos por intento y no se puede cambiar. Con `debug: true`, un `userId`, `accountId` o `id` inválido imprime un aviso sin mostrar el valor. Con `actor: 'system'` marcas los eventos que no hizo una persona directamente (tareas programadas, webhooks); por omisión es `'user'`.

**Llave rechazada y límites.** Tras un 401 o un 403 el cliente se detiene por el resto del proceso: descarta la cola (los eventos descartados cuentan en `failed` de ese `flush()`), `track` no registra y no se envía nada más. Tras un 429, los eventos de ese envío se quedan en la cola (con el mismo límite de 1000, se descartan antes los más antiguos) y no cuentan como entregados ni como fallidos; hasta que pase la espera (`Retry-After` más hasta 1 segundo, o una al azar que crece con cada 429 seguido, nunca más de unos 5 minutos), `flush()` devuelve ceros sin enviar. El módulo no crea temporizadores: salen con el primer `flush()` posterior a la espera. Si antes el proceso termina o la función no se vuelve a invocar, se pierden.

**Campo `control`.** En el cuerpo de cualquier respuesta, `control.stop: true` detiene el cliente igual que un 401, y `control.minIntervalSeconds` (ajustado a un valor de 5 a 3600) fija el tiempo mínimo entre peticiones desde ese momento: un `flush()` manda un lote de hasta 50 eventos y deja los demás en la cola, y antes de que pase el intervalo devuelve ceros. Las peticiones que ya habían salido juntas no se ven afectadas. Un cuerpo ausente o mal formado se ignora.

### Reintentos sin duplicar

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

Si el módulo no recibe `id`, genera un UUID nuevo para cada evento. Si tu función se reintenta y vuelve a registrar el mismo hecho, Periscat lo contaría dos veces. Pasa un `id` que salga del hecho mismo (el identificador de la factura, del pedido) y, si el hecho ya ocurrió, su `ts`. Periscat deduplica por `id`. El servicio rechaza los eventos con más de 72 horas de antigüedad o con fecha futura, así que un reintento muy tardío con el `ts` original puede ser rechazado (aparece en `rejected`). El `id` admite hasta 128 caracteres y no puede contener `@` ni `%40`; si no es válido, se reemplaza por un UUID.

## Eventos y propiedades registrados

Los nombres de eventos y de propiedades se registran en el catálogo de Periscat. El servidor ignora lo que no esté registrado. Una propiedad sin registrar se elimina y el evento se conserva. Un evento sin registrar no se guarda, aunque se cuenta su nombre para poder registrarlo. Lo anterior al registro no se recupera. El servidor contesta los eventos sin registrar como rechazados, y `flush()` los cuenta en `rejected`.

`page_viewed` y `session_started` son automáticos en el navegador y están reservados: `track` los ignora, en ambos paquetes.

## Límites

- Nombres de evento y de propiedad: `^[a-z][a-z0-9_]{0,63}$`. Un evento con otro nombre se ignora; una propiedad con otro nombre se elimina.
- Hasta 20 propiedades por evento; las demás se descartan.
- Valores: texto de hasta 200 caracteres (lo que sobra se corta), número finito o booleano. Otros valores se eliminan.
- Un texto que parezca un correo (también escrito con `%40`) o un JWT se elimina. Es una red de seguridad, no una garantía: no reconoce todos los datos personales. No envíes datos personales en propiedades, identificadores ni nombres de cuenta.
- Identificadores (`userId`, `accountId`, `id`): hasta 128 caracteres, sin `@` ni `%40`, no vacíos. Un número finito se convierte en texto.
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
| `accountName` | Con el primer evento que recibe el `accountId` tras `setAccount()` | Si das `accountId` | Nombre de la cuenta. |
| `anonymousId` | Mientras no haya `userId` | No | UUID aleatorio del navegador. |
| `idMode` | Con `anonymousId` | No | `stored` si el identificador se guarda en el navegador, `memory` si dura una carga de página. |
| `sessionId` | Sí | No | UUID de la sesión actual. |
| `path` | Sí, en todos | No | El patrón de `routePattern` o de `page()` (sin consulta ni ancla, con dígitos, UUID, `@` y segmentos largos con dígitos reemplazados por `:id`); sin él, la ruta real sin consulta ni ancla y con los segmentos que parecen identificadores reemplazados por `:id`. |
| `props` | Si las das | Si las das | Propiedades que pasaron los límites. |
| `appVersion` | Si das la opción | Si das la opción | Versión de tu aplicación. |

Cada petición agrega `v` (versión del formato, 1), `sentAt` (la hora de envío), `sdk` (`{ name, version }`: el paquete que envía, `@periscat/web` o `@periscat/node`, y su versión) y la llave: en el cuerpo si es del navegador, en el encabezado `Authorization` si es del servidor.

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

Los bloqueadores de anuncios y de rastreo, y algunas redes corporativas, pueden bloquear las peticiones del navegador, y el módulo no tiene forma de saberlo. Los eventos que no puedes perder (cobros, altas, cualquier cifra que lleve dinero o decisiones) envíalos desde el servidor con `@periscat/node`, y usa el navegador para la navegación y el uso de la interfaz.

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
