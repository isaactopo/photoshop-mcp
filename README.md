# MCP para Photoshop

Servidor MCP que controla el Photoshop de escritorio con 66 herramientas: documentos, capas, texto, formas, ajustes, estilos, selecciones, máscaras, filtros, objetos inteligentes, IA generativa, animación y trabajo por lotes. Para lo que no tiene herramienta propia están `batch_play`, `run_script` y `record_actions`.

> Proyecto no oficial, sin relación con Adobe ni respaldo suyo. Adobe, Photoshop y Firefly son marcas de Adobe.
>
> **Estado:** probado en macOS con Photoshop 2026 (27.10) y el motor ExtendScript. El plugin UXP todavía no se ha probado en un Photoshop real.

## Cómo funciona

```
Claude ──stdio──> servidor MCP ──WebSocket local──> plugin UXP «MCP Bridge» ──> Photoshop
                       └────────── AppleScript + ExtendScript ─────────────────────┘
```

Hay dos motores y el servidor elige solo:

| | Plugin UXP | ExtendScript |
|---|---|---|
| Instalación | Plugin en Photoshop 25 o posterior | Ninguna, solo macOS |
| Vista previa | Rápida, directa | Duplica el documento |
| Grabar acciones, menús, muestreo de color | Sí | No |
| GIF y exportar trazados | No, usa el otro motor | Sí |

## Instalación

Necesitas macOS, Photoshop y Node.js 20 o posterior.

1. **Servidor.**
   ```bash
   git clone https://github.com/isaactopo/photoshop-mcp.git
   cd photoshop-mcp
   npm install
   ```
2. **Conectar con Claude.** Una de las dos, desde esa carpeta:
   - Claude Desktop: `npm run package` y doble clic en `dist/photoshop.mcpb`.
   - Claude Code: `claude mcp add photoshop -s user -- node "$PWD/src/index.js"`
3. **Permiso de macOS.** La primera vez, macOS pregunta si Claude puede controlar Photoshop. Acepta. Se cambia en Ajustes del Sistema > Privacidad y seguridad > Automatización.
   Para que `screenshot` vea la ventana de Photoshop hace falta otro permiso, en Ajustes del Sistema > Privacidad y seguridad > Grabación de pantalla. Actívalo para la app desde la que usas el servidor (Claude, o tu terminal) y reiníciala. Es opcional: lo demás funciona sin él.
4. **Plugin (opcional, sin probar).** Abre UXP Developer Tools, «Add Plugin», elige `plugin/manifest.json` y pulsa «Load». También puedes abrir `dist/mcp-bridge.ccx` con Creative Cloud. El panel «MCP Bridge» se pone en verde al conectar.

Con los pasos 1 a 3 ya funciona. El 4 añade lo que solo puede hacer el plugin.

## Seguridad

- El servidor solo escucha en `127.0.0.1` y exige una clave privada (`~/.photoshop-mcp/token`), que el plugin lee solo.
- Nunca sobrescribe un archivo sin `overwrite: true`, ni cierra un documento con cambios sin que se le diga.
- Cada edición es un solo paso de deshacer y se revierte si falla.
- `run_script` ejecuta código dentro de Photoshop. Se quita con `PHOTOSHOP_MCP_DISABLE_SCRIPTS=1`.
- `screenshot` captura solo las ventanas de Photoshop, nunca la pantalla entera ni otras apps, y borra los archivos temporales al terminar.
- Las herramientas `generative_*` y `generate_image` gastan créditos generativos de Adobe.

## Variables de entorno

| Variable | Uso |
|---|---|
| `PHOTOSHOP_APP` | Ruta de la app. Por defecto, la versión más nueva de `/Applications` |
| `PHOTOSHOP_MCP_ENGINE` | `auto`, `uxp` o `extendscript` |
| `PHOTOSHOP_MCP_PORT` | Puerto local (47821). Si lo cambias, cámbialo también en `plugin/main.js` y `plugin/manifest.json` |
| `PHOTOSHOP_MCP_DISABLE_SCRIPTS` | `1` quita `run_script` |

## Pruebas

- `npm test`: pruebas con un Photoshop simulado. Comprueban el puente, los parámetros y la forma de los comandos, no el resultado en Photoshop.
- `npm run selftest`: ejecuta las herramientas en tu Photoshop real, en documentos de prueba que cierra sin guardar, y deja un informe con imágenes. Añade `-- --engine extendscript` o `-- --engine uxp` para elegir motor, y `-- --generative` para probar la IA, que gasta créditos.

## Código

- `src/bridge/`: motores y elección entre ellos.
- `src/tools/`: herramientas, por temas.
- `src/descriptors.js`: piezas de los comandos de Photoshop (colores, unidades, degradados, trazados SVG).
- `jsx/runtime.jsx`: parte que corre en ExtendScript. `plugin/`: parte que corre en UXP.

## Licencia

[MIT](LICENSE).

Gracias a [alisaitteke/photoshop-mcp](https://github.com/alisaitteke/photoshop-mcp) (MIT), que sirvió de referencia para los nombres de las claves de Firefly en Photoshop. Aquí no se usa su código.
