# @periscat/web

> **Versión previa (0.1.0).** El servicio de Periscat todavía no está abierto al público: hace falta una llave y por ahora no hay registro público. Sin llave, este paquete no hace nada.
>
> **Pre-release (0.1.0).** The Periscat service is not open to the public yet: a key is required and there is no public sign-up for now. Without a key, this package does nothing.

SDK de Periscat para el navegador: vistas de página, sesiones y eventos propios. Sin dependencias, menos de 5 KB comprimido con gzip. Usa la llave pública (`psc_pub_`).

Periscat SDK for the browser: page views, sessions and custom events. No dependencies, under 5 KB gzipped. Use the public key (`psc_pub_`).

```sh
npm install @periscat/web
```

<!-- example: examples/web.ts#minimal -->
```ts
import { createPeriscat } from '@periscat/web'

export const periscat = createPeriscat({ key: 'psc_pub_your_key', site: 'public' })

periscat.track('quote_requested', { plan: 'pro', seats: 5 })
```

Si tu página usa Content-Security-Policy, permite `connect-src https://in.periscat.com`. Con una sesión iniciada, usa `site: 'app'` e `identify()` (ver la documentación completa).

Documentación completa, privacidad y límites: [README en español](https://github.com/Enterlapps/periscat-js#readme).

If your page uses a Content-Security-Policy, allow `connect-src https://in.periscat.com`. For signed-in people use `site: 'app'` and `identify()` (see the full documentation).

Full documentation, privacy and limits: [README in English](https://github.com/Enterlapps/periscat-js/blob/main/README.en.md).
