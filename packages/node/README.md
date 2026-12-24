# @periscat/node

> **Versión previa (0.1.0).** El servicio de Periscat todavía no está abierto al público: hace falta una llave y por ahora no hay registro público. Sin llave, este paquete no hace nada.
>
> **Pre-release (0.1.0).** The Periscat service is not open to the public yet: a key is required and there is no public sign-up for now. Without a key, this package does nothing.

SDK de Periscat para servidores y funciones serverless. Sin dependencias; requiere Node.js 20 o superior. Usa la llave secreta (`psc_sec_`) desde una variable de entorno, nunca en el código, y espera `flush()` antes de responder.

Periscat SDK for servers and serverless functions. No dependencies; requires Node.js 20 or later. Use the secret key (`psc_sec_`) from an environment variable, never in code, and await `flush()` before responding.

```sh
npm install @periscat/node
```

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

`timeoutMs` (2000 ms por omisión) es el tiempo total de un `flush()`, reintento incluido: mantenlo por debajo del tiempo límite de tu función.

Documentación completa, privacidad y límites: [README en español](https://github.com/periscat/periscat-js#readme).

`timeoutMs` (2000 ms by default) is the total time of one `flush()`, retry included: keep it below your function's timeout.

Full documentation, privacy and limits: [README in English](https://github.com/periscat/periscat-js/blob/main/README.en.md).
