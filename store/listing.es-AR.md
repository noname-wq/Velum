# Store listing: Spanish (Argentina)

Translation of [`listing.en.md`](listing.en.md); change both together. Locale `es-ar` on Firefox Add-ons.
Velum's interface has one Spanish, so the short description (`extDescription`) and the names of features are
those of [`messages.json`](../public/_locales/es/messages.json); the rest follows Argentine
usage and addresses the reader as “vos”.
Not reviewed by a native speaker yet; corrections are welcome.

## Description

```text
Velum bloquea anuncios, rastreadores y molestias de forma discreta y rápida, y explica lo que hizo. Sin telemetría, sin cuentas, sin “anuncios aceptables” y sin avisos para pasar a una versión de pago o donar. Es gratuito y de código abierto (GPL-3.0).

RÁPIDO DESDE EL DISEÑO
• Las listas de filtros incluidas (EasyList, EasyPrivacy, filtros de uBlock, listas de AdGuard y más) se compilan en reglas de bloqueo listas para usar antes de cada versión, así que tu navegador no tiene que procesar las listas originales.
• Los elementos se ocultan sin desperdicio: solo se aplican las reglas que una página puede necesitar, y así las páginas se mantienen livianas.
• Pequeños scripts de las listas de filtros neutralizan los anuncios de video, los muros antibloqueo y los rastreadores antes de que se ejecuten los scripts de la página.
• Las pestañas que las páginas abren hacia direcciones publicitarias conocidas se cierran solas. Los enlaces en los que hacés clic siguen abiertos.

PROTECCIÓN A LA MEDIDA DE CADA SITIO
• Cuatro niveles, predeterminados o por sitio: Relajado solo bloquea solicitudes; Equilibrado también oculta los restos; Estricto también bloquea fuentes y marcos de terceros; Máximo también bloquea scripts de terceros.
• Pausá cualquier sitio con un clic desde la ventana de Velum, para siempre o solo por un rato.
• Ocultá un elemento o pausá el sitio con un atajo de teclado o desde el menú contextual.

CUANDO UN SITIO DEJA DE FUNCIONAR
• “Reparar este sitio” vuelve a cargar la página con partes de la protección desactivadas, te pregunta si funciona y reduce la causa a una sola dirección bloqueada o función. El arreglo se aplica solo a ese sitio y se puede deshacer en cualquier momento.
• Cuando parece que una página no funciona bien, la ventana de Velum lo propone por sí sola. Se determina en tu dispositivo y nunca se reporta a nadie.

AVISOS DE COOKIES
• Velum responde “rechazar todo” a los avisos de cookies en los sitios que usan una plataforma de consentimiento conocida (unas 2.100 reglas) y después oculta lo que queda. Nunca acepta. Podés desactivarlo en todos los sitios o en uno solo desde la ventana de Velum.

MÁS PRIVACIDAD
• Las etiquetas de rastreo como utm_source, fbclid y gclid se quitan de las direcciones antes de que cargue la página.
• Envía la señal Global Privacy Control, que les indica a los sitios que te oponés a que vendan o compartan tus datos.
• Los enlaces de resultados de búsqueda y redes sociales que pasan por redirecciones de rastreo de clics abren directamente el destino.
• Los enlaces ya no envían solicitudes “ping” ocultas, y WebRTC puede mantenerse detrás de tu proxy.
• Aparece una página de advertencia antes de abrir un sitio conocido por malware o phishing.
• Las páginas falsas de “verificá que sos humano” que te piden pegar un comando en Ejecutar de Windows o en una terminal no pueden poner comandos de estafas conocidas en tu portapapeles.
• Las ventanas privadas en las que permitís Velum quedan fuera de los contadores y del informe de privacidad.

TODO A LA VISTA Y BAJO CONTROL
• Registro de solicitudes: cada solicitud de una pestaña, con el filtro y la lista exactos detrás de cada bloqueo, además de las reglas de ocultación y los scripts que actúan en la página. También como panel “Velum” en las herramientas para desarrolladores.
• Ocultar elemento: señalá cualquier cosa de una página y ocultala, con un control de precisión y opción de deshacer.
• Informe de privacidad: qué empresas intentaron seguirte esta semana y en cuántos sitios, calculado en tu dispositivo.
• Ajustes de sitios: interruptores sencillos para YouTube Shorts, recomendaciones y comentarios, las tendencias de X y “A quién seguir”, ventanas emergentes, widgets de chat, avisos de “abrir en la app”, solicitudes de notificaciones y videos que se reproducen solos.
• Mis filtros: escribí tus propios filtros con la sintaxis de uBlock Origin o AdGuard, con resaltado y verificación línea por línea, o suscribite a cualquier lista por su dirección.
• Reportá un anuncio que se coló o un sitio con fallas a quienes mantienen la lista de filtros: Velum redacta el borrador. No se envía nada hasta que vos envíes el reporte.
• Paleta de comandos (Ctrl+K), configuración inicial, temas claro y oscuro.
• En español, inglés, ucraniano, alemán, francés, portugués (Brasil), neerlandés, turco, japonés y chino simplificado.

SIEMPRE AL DÍA, SIEMPRE TUYO
• Las listas de filtros se actualizan cada 6 horas entre versiones con un pequeño archivo firmado que se verifica antes de aplicarse. La descarga no lleva identificadores y se puede desactivar.
• Importá tus filtros, listas y sitios de confianza desde una copia de seguridad de uBlock Origin.
• Exportá tus ajustes a una copia de seguridad cifrada con contraseña o mantenelos sincronizados con la cuenta de tu navegador. Velum no tiene servidor.
• Las organizaciones pueden definir y bloquear los ajustes de Velum mediante las políticas empresariales del navegador.

PRIVACIDAD
Velum no recopila, transmite, vende ni comparte ningún dato personal. Todo lo que registra, como el registro de solicitudes y el informe de privacidad, se queda en tu dispositivo. Política de privacidad (en inglés): https://github.com/noname-wq/Velum/blob/main/PRIVACY.md

Código fuente y reporte de problemas: https://github.com/noname-wq/Velum
```

## Screenshot captions

| File | Caption |
| --- | --- |
| `screenshot-1-popup.png` | La ventana de Velum: lo que se bloqueó en esta página, el nivel de protección y herramientas a un clic |
| `screenshot-2-overview.png` | El resumen del panel |
| `screenshot-3-request-log.png` | El registro de solicitudes muestra el filtro y la lista detrás de cada bloqueo |
| `screenshot-4-privacy-report.png` | El informe de privacidad semanal, calculado en tu dispositivo |
| `screenshot-5-lists.png` | Listas de filtros, en el tema oscuro |
