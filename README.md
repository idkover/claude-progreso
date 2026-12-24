# progreso

Un mod para Claude Code que muestra cómo va el trabajo, sin salir del chat.

- **Barra sobre el prompt:** sigue automáticamente el plan de la sesión principal (la lista de tareas de la app de escritorio o `TodoWrite` en la terminal), con una barra de píxeles, «Tareas 2/4», el porcentaje y cuántas tareas corren en segundo plano.
- **Panel `/agentes`:** tarjetas con el costo, los tokens y el tiempo de toda la sesión; la sesión principal con su modelo, esfuerzo, tokens, costo estimado y tiempo activo, junto a los pasos de su plan; los comandos y monitores en segundo plano; y cada subagente con su modelo, esfuerzo, avance por pasos, tokens, costo estimado y duración, dibujado como un pequeño Claude pixelado con un gorro del color del esfuerzo.
- **Gorros por esfuerzo:** blanco (bajo), verde `#1BCF3C` (medio), azul `#1B5CC4` (alto), amarillo `#FBFF0A` (extra) y morado `#BA0AFF` (máx).
- **Claude trabajando:** mientras una tarea está en ejecución (un turno de la sesión principal o un subagente), el pequeño Claude saca su laptop, teclea hasta que termina y la vuelve a guardar.
- **Ultracode 😈:** al activar Ultracode en el menú de esfuerzo, el pequeño Claude de la sesión se transforma con una animación en un Claude endemoniado, con cuernos, ojos encendidos y colmillos, y se queda así mientras Ultracode esté encendido.
- **Avance en el teléfono (opcional):** envía el plan, los subagentes, el costo y el tiempo a un canal de ntfy.sh, para mostrarlos en un widget.
- **Herramientas para Claude:** `progress` (progreso general y subagentes planeados) y `step` (avance de cada subagente).

## Instalación

En la terminal, en el prompt de Claude Code:

```
/plugin install progreso --marketplace idkover/claude-progreso
```

Responde `y` para agregar el marketplace y elige el alcance (usuario).

Desde una consola:

```
claude plugin install progreso --marketplace idkover/claude-progreso
```

En la app de escritorio, donde `/plugin` no funciona: haz clic en **+** junto al cuadro del prompt, luego **Plugins**, **Add marketplace** con `idkover/claude-progreso` y después **Add plugin**.

## Uso

- La barra aparece sola cuando Claude arma un plan, lanza subagentes o corre tareas en segundo plano. **✕** la oculta y **×N** abre el panel.
- `/agentes` abre o cierra el panel.

## Avance en el teléfono

Está apagado hasta que definas la variable de entorno `PROGRESO_CANAL` con el nombre de tu canal de [ntfy.sh](https://ntfy.sh). En Windows, en PowerShell:

```
[Environment]::SetEnvironmentVariable('PROGRESO_CANAL', 'tu-canal', 'User')
```

Cierra Claude por completo y vuelve a abrirlo. Usa un nombre largo y al azar: quien lo conozca puede leer los nombres de tus tareas, el costo y la carpeta del proyecto.

El mod hace un POST como máximo cada 30 segundos, con el último estado, más uno al cerrar la sesión:

```
{"sesion":"mi-proyecto","estado":"trabajando|espera|listo","hechas":5,"total":8,
 "pasos":[{"t":"Paso","e":0}],"agentes":[{"t":"Nombre","h":3,"n":7,"fin":false}],
 "costo":2.37,"tokens":1840000,"activoMs":2520000}
```

`e` es 0 pendiente, 1 en curso y 2 hecho.

## Notas

- **Tokens.** Salen del uso que reporta la API al final de cada turno (entrada, salida, lectura y escritura de caché), así que coinciden con lo facturado.
- **Costos estimados.** Se calculan con la tarifa oficial de la API de Anthropic por modelo (`PRICES` en `hooks/register.tsx`, consultada el 2026-12-04): entrada, salida, lectura de caché y escritura de caché de 5 minutos y de 1 hora, más el tramo de Haiku 5.5 para prompts de más de 100.000 tokens (estimado por turno). Son costos equivalentes a la API, no lo que cobra una suscripción, y la tabla hay que actualizarla si cambia la tarifa. No incluye modo rápido, residencia de datos ni lotes.
- **Tarjeta «Costo (/cost)».** Cuando Claude Code lo ofrece, la tarjeta muestra su propio total de la sesión, el mismo de `/cost`; el desglose por fila usa la tabla.
- **Tareas en segundo plano.** Se marcan como terminadas al final del turno en que la app deja de listarlas, así que la duración puede quedar algo más larga que la real.
- **Prompts de subagentes.** El mod agrega una línea opcional al prompt de cada subagente para que reporte su avance con `step`.
- **Terminal.** Los dibujos SVG se ven en la app de escritorio; en la terminal la barra y el panel se muestran como texto.
- Usa la API de hooks de función de Claude Code, que está en acceso anticipado y puede cambiar entre versiones. Probado con Claude Code 2.1.326.

## Licencia

MIT
