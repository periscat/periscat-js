# @atalvik/node

> **Versión previa (0.1.0).** El servicio de Atalvik todavía no está abierto al público: hace falta una llave y por ahora no hay registro público. Sin llave, este paquete no hace nada.
>
> **Pre-release (0.1.0).** The Atalvik service is not open to the public yet: a key is required and there is no public sign-up for now. Without a key, this package does nothing.

SDK de Atalvik para servidores y funciones Lambda. Sin dependencias; requiere Node.js 20 o superior. Usa la llave secreta (`atk_sec_`) desde una variable de entorno, nunca en el código, y espera `flush()` antes de responder.

Atalvik SDK for servers and Lambda functions. No dependencies; requires Node.js 20 or later. Use the secret key (`atk_sec_`) from an environment variable, never in code, and await `flush()` before responding.

```sh
npm install @atalvik/node
```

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

`timeoutMs` (2000 ms por omisión) es el tiempo total de un `flush()`, reintento incluido: mantenlo por debajo del tiempo límite de tu función.

Documentación completa, privacidad y límites: [README en español](https://github.com/atalvik/atalvik-js#readme).

`timeoutMs` (2000 ms by default) is the total time of one `flush()`, retry included: keep it below your function's timeout.

Full documentation, privacy and limits: [README in English](https://github.com/atalvik/atalvik-js/blob/main/README.en.md).
