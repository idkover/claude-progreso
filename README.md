# progreso

Un mod para Claude Code que muestra cómo va el trabajo, sin salir del chat.

- **Barra sobre el prompt:** sigue automáticamente el plan de la sesión principal (la lista de tareas de la app de escritorio o `TodoWrite` en la terminal), con una barra de píxeles, «Tareas 2/4», el porcentaje y cuántas tareas corren en segundo plano.
- **Panel `/agentes`:** tarjetas con el costo, los tokens y el tiempo de toda la sesión; la sesión principal con su modelo, esfuerzo, tokens, costo estimado y tiempo activo, junto a los pasos de su plan; los comandos y monitores en segundo plano; y cada subagente con su modelo, esfuerzo, avance por pasos, tokens, costo estimado y duración, dibujado como un pequeño Claude pixelado con un gorro del color del esfuerzo.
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

## Notas

- **Costos estimados.** Se calculan con una tabla de precios por millón de tokens (`PRICES` en `hooks/register.tsx`); ajústala a la tarifa vigente.
- **Tareas en segundo plano.** Se marcan como terminadas al final del turno en que la app deja de listarlas, así que la duración puede quedar algo más larga que la real.
- **Prompts de subagentes.** El mod agrega una línea opcional al prompt de cada subagente para que reporte su avance con `step`.
- **Terminal.** Los dibujos SVG se ven en la app de escritorio; en la terminal la barra y el panel se muestran como texto.
- Usa la API de hooks de función de Claude Code, que está en acceso anticipado y puede cambiar entre versiones. Probado con Claude Code 2.1.326.

## Licencia

MIT
