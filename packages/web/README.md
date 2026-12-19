# @atalvik/web

> **Versión previa (0.1.0).** El servicio de Atalvik todavía no está abierto al público: hace falta una llave y por ahora no hay registro público. Sin llave, este paquete no hace nada.
>
> **Pre-release (0.1.0).** The Atalvik service is not open to the public yet: a key is required and there is no public sign-up for now. Without a key, this package does nothing.

SDK de Atalvik para el navegador: vistas de página, sesiones y eventos propios. Sin dependencias, menos de 5 KB comprimido con gzip. Usa la llave pública (`atk_pub_`).

Atalvik SDK for the browser: page views, sessions and custom events. No dependencies, under 5 KB gzipped. Use the public key (`atk_pub_`).

```sh
npm install @atalvik/web
```

<!-- example: examples/web.ts#minimal -->
```ts
import { createAtalvik } from '@atalvik/web'

export const atalvik = createAtalvik({ key: 'atk_pub_your_key', site: 'public' })

atalvik.track('quote_requested', { plan: 'pro', seats: 5 })
```

Si tu página usa Content-Security-Policy, permite `connect-src https://in.atalvik.com`. Con una sesión iniciada, usa `site: 'app'` e `identify()` (ver la documentación completa).

Documentación completa, privacidad y límites: [README en español](https://github.com/atalvik/atalvik-js#readme).

If your page uses a Content-Security-Policy, allow `connect-src https://in.atalvik.com`. For signed-in people use `site: 'app'` and `identify()` (see the full documentation).

Full documentation, privacy and limits: [README in English](https://github.com/atalvik/atalvik-js/blob/main/README.en.md).
