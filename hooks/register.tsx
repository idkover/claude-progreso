import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRow, AgentStatusRow, BgKind, BgTask, Flow, MainUsage, PlanItem, Planned, Ultra } from '../types'

const PANE = 'progreso-agentes'
const PANE_TITLE = 'Agentes'
const TOOL_PROGRESS_FULL = 'mcp__progreso__progress'
const TOOL_STEP_FULL = 'mcp__progreso__step'

const flow = atom({ plugin: 'progreso', key: 'flow' } as const, null, { shape: 'flow-2' })
const agents = atom({ plugin: 'progreso', key: 'agents' } as const, [], { shape: 'agents-2' })
const plan = atom({ plugin: 'progreso', key: 'plan' } as const, [], { shape: 'plan-1' })
const bg = atom({ plugin: 'progreso', key: 'bg' } as const, [], { shape: 'bg-1' })
const EMPTY_MAIN: MainUsage = {
  model: '',
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
  activeMs: 0,
}
const main = atom({ plugin: 'progreso', key: 'main' } as const, EMPTY_MAIN, { shape: 'main-1' })
const ultra = atom({ plugin: 'progreso', key: 'ultra' } as const, { isOn: false, since: 0 } as Ultra, {
  shape: 'ultra-1',
})
const isBandHidden = atom({ plugin: 'progreso', key: 'isBandHidden' } as const, false)
const isFinishedCollapsed = atom({ plugin: 'progreso', key: 'isFinishedCollapsed' } as const, false)

// ---------- Costos (estimados) ----------

// Tarifa oficial de la API de Anthropic, en USD por millón de tokens.
// Fuente: platform.claude.com/docs/en/about-claude/pricing (consultada el 2026-12-04).
// in = entrada, out = salida, w5m / w1h = escritura de caché de 5 minutos / 1 hora, read = lectura de caché.
type Rate = { in: number; out: number; w5m: number; w1h: number; read: number }
type Price = { name: string; match: RegExp; rate: Rate; long?: Rate }

// Del más específico al más general: el primero que coincide gana.
const PRICES: Price[] = [
  { name: 'Fable 5.2', match: /(fable|mythos)-5-2/i, rate: { in: 8, out: 40, w5m: 10, w1h: 16, read: 0.2 } },
  { name: 'Fable 5.1', match: /(fable|mythos)-5-1/i, rate: { in: 10, out: 50, w5m: 12.5, w1h: 20, read: 0.25 } },
  { name: 'Fable 5', match: /(fable|mythos)-5(?!-\d)/i, rate: { in: 10, out: 50, w5m: 12.5, w1h: 20, read: 1 } },
  { name: 'Opus 5.5', match: /opus-5-5/i, rate: { in: 4, out: 20, w5m: 5, w1h: 8, read: 0.2 } },
  { name: 'Opus 5 / 4.5–4.8', match: /opus-(5(?!-\d)|4-[5-8])/i, rate: { in: 5, out: 25, w5m: 6.25, w1h: 10, read: 0.5 } },
  { name: 'Opus 4 / 4.1', match: /opus-4(-1)?(?!-\d)/i, rate: { in: 15, out: 75, w5m: 18.75, w1h: 30, read: 1.5 } },
  { name: 'Sonnet 5.5', match: /sonnet-5-5/i, rate: { in: 2, out: 10, w5m: 2.5, w1h: 4, read: 0.1 } },
  { name: 'Sonnet 5', match: /sonnet-5(?!-\d)/i, rate: { in: 2, out: 10, w5m: 2.5, w1h: 4, read: 0.2 } },
  { name: 'Sonnet 4.x', match: /sonnet-4/i, rate: { in: 3, out: 15, w5m: 3.75, w1h: 6, read: 0.3 } },
  {
    name: 'Haiku 5.5',
    match: /haiku-5-5/i,
    rate: { in: 0.1, out: 0.5, w5m: 0.125, w1h: 0.2, read: 0.01 },
    // Prompts de más de 100.000 tokens.
    long: { in: 0.5, out: 2.5, w5m: 0.625, w1h: 1, read: 0.05 },
  },
  { name: 'Haiku 4.5', match: /haiku-4/i, rate: { in: 1, out: 5, w5m: 1.25, w1h: 2, read: 0.1 } },
  // Alias sin versión (p. ej. "opus", "haiku"): la generación actual.
  { name: 'Fable', match: /fable|mythos/i, rate: { in: 8, out: 40, w5m: 10, w1h: 16, read: 0.2 } },
  { name: 'Opus', match: /opus/i, rate: { in: 4, out: 20, w5m: 5, w1h: 8, read: 0.2 } },
  { name: 'Sonnet', match: /sonnet/i, rate: { in: 2, out: 10, w5m: 2.5, w1h: 4, read: 0.1 } },
  {
    name: 'Haiku',
    match: /haiku/i,
    rate: { in: 0.1, out: 0.5, w5m: 0.125, w1h: 0.2, read: 0.01 },
    long: { in: 0.5, out: 2.5, w5m: 0.625, w1h: 1, read: 0.05 },
  },
]
// Un modelo desconocido se cobra como Opus 5.5, el modelo por defecto.
const FALLBACK: Price = { name: 'desconocido', match: /^$/, rate: { in: 4, out: 20, w5m: 5, w1h: 8, read: 0.2 } }
const LONG_PROMPT = 100_000

function priceOf(model: string) {
  return PRICES.find(p => p.match.test(model)) ?? FALLBACK
}

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; write1h: number }

// Lo que la API reportó en el turno, separando la escritura de caché de 1 hora cuando viene informada.
function usageOf(u: {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  ephemeral_1h_input_tokens?: number
} | undefined): Usage {
  return {
    input: u?.input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
    cacheRead: u?.cache_read_input_tokens ?? 0,
    cacheWrite: u?.cache_creation_input_tokens ?? 0,
    write1h: Math.min(u?.ephemeral_1h_input_tokens ?? 0, u?.cache_creation_input_tokens ?? 0),
  }
}

// `requests` es cuántas peticiones tuvo el turno: con eso se estima el tamaño medio del prompt
// para el tramo de Haiku 5.5 de más de 100.000 tokens (la API lo cobra por petición).
function costOf(model: string, u: Usage, requests = 1) {
  const p = priceOf(model)
  const avgPrompt = (u.input + u.cacheRead + u.cacheWrite) / Math.max(1, requests)
  const r = p.long && avgPrompt > LONG_PROMPT ? p.long : p.rate
  const write5m = Math.max(0, u.cacheWrite - u.write1h)
  return (
    (u.input * r.in + u.output * r.out + u.cacheRead * r.read + write5m * r.w5m + u.write1h * r.w1h) / 1_000_000
  )
}

// Peticiones por turno, para el cálculo de arriba.
const stepsByTurn = new Map<string, number>()

// ---------- Formato ----------

function prettyModel(model: string) {
  const m = model.match(/(haiku|sonnet|opus|fable)[-\s]?(\d+(?:[-.]\d+)?)?/i)
  if (!m || !m[1]) return model
  const name = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase()
  return m[2] ? `${name} ${m[2].replace('-', '.')}` : name
}

function tokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return String(n)
}

function clock(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function money(n: number) {
  return `≈$${n.toFixed(2)}`
}

function totalTokens(a: AgentRow) {
  return a.inputTokens + a.cacheReadTokens + a.cacheWriteTokens + a.outputTokens
}

// ---------- Esfuerzo → etiqueta y color ----------

type Tone = { label: string; color: string }

function toneOf(effort?: string): Tone {
  switch (effort) {
    case 'low':
      return { label: 'bajo', color: '#FFFFFF' }
    case 'medium':
      return { label: 'medio', color: '#1BCF3C' }
    case 'high':
      return { label: 'alto', color: '#1B5CC4' }
    case 'xhigh':
      return { label: 'extra', color: '#FBFF0A' }
    case 'max':
      return { label: 'máx', color: '#BA0AFF' }
    default:
      return { label: 'normal', color: '#9d8cff' }
  }
}

// ---------- Dibujos SVG ----------

// El pequeño Claude pixelado. H = gorro (color del esfuerzo), X = cuerpo, E = ojos.
const CLAUDE_BODY = '#d97757'
const SPRITE = [
  '.....HHHH.....',
  '...HHHHHHHH...',
  '..XXXXXXXXXX..',
  '..XXEXXXXEXX..',
  '..XXEXXXXEXX..',
  'XXXXXXXXXXXXXX',
  'XXXXXXXXXXXXXX',
  '..XXXXXXXXXX..',
  '..X.X....X.X..',
  '..X.X....X.X..',
]

function robotSvg(hat: string, isDim = false, hasHat = true) {
  const px = 3
  const w = SPRITE[0]!.length * px
  const h = SPRITE.length * px
  const body = isDim ? '#6b4a3c' : CLAUDE_BODY
  let rects = ''
  SPRITE.forEach((row, y) => {
    ;[...row].forEach((c, x) => {
      const fill = c === 'X' ? body : c === 'E' ? '#141414' : c === 'H' && hasHat ? hat : null
      if (fill) rects += `<rect x="${x * px}" y="${y * px}" width="${px}" height="${px}" fill="${fill}"/>`
    })
  })
  const op = isDim ? ' opacity="0.6"' : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges"${op}>${rects}</svg>`
}

// Pseudoaleatorio estable para que la textura no "parpadee" en cada redibujo.
function noise(i: number) {
  const x = Math.sin(i * 12.9898) * 43758.5453
  return x - Math.floor(x)
}

function pixelBarSvg(done: number, total: number, label: string) {
  const cols = 96
  const rows = 4
  const cell = 4
  const gap = 1
  const padY = 6
  const w = cols * (cell + gap)
  const h = rows * (cell + gap) + padY * 2
  const ratio = total > 0 ? Math.min(1, done / total) : 0
  const filled = Math.round(ratio * cols)

  let rects = `<rect x="0" y="0" width="${w}" height="${h}" rx="${h / 2}" fill="#232323"/>`
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < rows; y++) {
      const n = noise(x * rows + y + 1)
      const isOn = x < filled
      if (!isOn && n > 0.3) continue
      const fill = isOn ? '#8b7cf6' : '#4a4a4a'
      const op = isOn ? (0.35 + n * 0.65).toFixed(2) : (0.25 + n).toFixed(2)
      rects += `<rect x="${x * (cell + gap) + 2}" y="${y * (cell + gap) + padY}" width="${cell}" height="${cell}" fill="${fill}" opacity="${op}"/>`
    }
  }

  // Píldora con la etiqueta, centrada donde termina el avance.
  const pillW = 8 + label.length * 8
  const pillH = h - 4
  const edge = filled * (cell + gap)
  const pillX = Math.max(2, Math.min(w - pillW - 2, edge - pillW / 2))
  rects +=
    `<rect x="${pillX}" y="2" width="${pillW}" height="${pillH}" rx="${pillH / 2}" fill="#9d8cff"/>` +
    `<text x="${pillX + pillW / 2}" y="${h / 2 + 5}" text-anchor="middle" font-family="system-ui,Segoe UI,sans-serif" font-size="14" font-weight="600" fill="#17122e">${label}</text>`

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges">${rects}</svg>`
}

function thinBarSvg(ratio: number, color: string) {
  const w = 600
  const h = 6
  const fill = Math.round(Math.max(0, Math.min(1, ratio)) * w)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><rect width="${w}" height="${h}" rx="3" fill="#2e2e2e"/><rect width="${fill}" height="${h}" rx="3" fill="${color}"/></svg>`
}

function dotSvg(color: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="${color}"/></svg>`
}

// ---------- Ultracode: el pequeño Claude endemoniado ----------

// H = cuernos, X = cuerpo, E = ojos encendidos, F = colmillos, T = cola.
const DEMON = [
  '.H..........H.',
  '.HH........HH.',
  '..XXXXXXXXXX..',
  '..XXEXXXXEXX..',
  '..XXEXXXXEXX..',
  'XXXXXXXXXXXXXX',
  'XXXXFXXXXFXXXX',
  '..XXXXXXXXXX.T',
  '..X.X....X.XT.',
  '..X.X....X.X..',
]
const DEMON_BODY = '#B3001B'
const DEMON_HORN = '#FF3B30'
const ANIM_FRAMES = 20
const ANIM_STEP_MS = 120
const ANIM_MS = ANIM_FRAMES * ANIM_STEP_MS

function hex(c: string) {
  const n = parseInt(c.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const
}

function mix(a: string, b: string, t: number) {
  const x = hex(a)
  const y = hex(b)
  const k = Math.max(0, Math.min(1, t))
  const c = x.map((v, i) => Math.round(v + (y[i]! - v) * k))
  return '#' + c.map(v => v.toString(16).padStart(2, '0')).join('')
}

function gridSvg(cells: string, dx = 0, extra = '') {
  const px = 3
  const w = 14 * px
  const h = 10 * px
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges"><g transform="translate(${dx} 0)">${cells}</g>${extra}</svg>`
}

function paint(grid: string[], colorOf: (c: string, x: number, y: number) => string | null) {
  const px = 3
  let rects = ''
  grid.forEach((row, y) => {
    ;[...row].forEach((c, x) => {
      const fill = colorOf(c, x, y)
      if (fill) rects += `<rect x="${x * px}" y="${y * px}" width="${px}" height="${px}" fill="${fill}"/>`
    })
  })
  return rects
}

// Chispas alrededor durante la transformación.
function sparks(frame: number) {
  const px = 3
  let out = ''
  for (let i = 0; i < 8; i++) {
    const n = noise(frame * 13 + i * 7)
    const m = noise(frame * 29 + i * 3)
    const x = Math.floor(n * 14)
    const y = Math.floor(m * 10)
    const color = i % 2 === 0 ? '#FF8A00' : '#FFE600'
    out += `<rect x="${x * px}" y="${y * px}" width="${px}" height="${px}" fill="${color}" opacity="${(0.5 + n / 2).toFixed(2)}"/>`
  }
  return out
}

// El Claude endemoniado, quieto.
function demonSvg(glow = true) {
  return gridSvg(
    paint(DEMON, c =>
      c === 'X' || c === 'T'
        ? DEMON_BODY
        : c === 'H'
          ? DEMON_HORN
          : c === 'E'
            ? glow
              ? '#FFE600'
              : '#FF8A00'
            : c === 'F'
              ? '#FFFFFF'
              : null,
    ),
  )
}

// Un cuadro de la animación: tiembla, destella, le salen cuernos y se vuelve rojo, y echa chispas.
function demonFrame(frame: number, hat: string) {
  if (frame < 6) {
    const cells = paint(SPRITE, c => (c === 'X' ? CLAUDE_BODY : c === 'E' ? '#141414' : c === 'H' ? hat : null))
    return gridSvg(cells, frame % 2 === 0 ? -2 : 2)
  }
  if (frame < 10) {
    const flash = frame % 2 === 0 ? '#FFFFFF' : DEMON_BODY
    return gridSvg(paint(SPRITE, c => (c === 'X' ? flash : c === 'E' ? '#141414' : null)), 0, sparks(frame))
  }
  if (frame < 14) {
    const t = (frame - 9) / 4
    const body = mix(CLAUDE_BODY, DEMON_BODY, t)
    const cells = paint(DEMON, (c, _x, y) =>
      c === 'H'
        ? y >= 1 || t > 0.5
          ? DEMON_HORN
          : null
        : c === 'X' || (c === 'T' && t > 0.5)
          ? body
          : c === 'E'
            ? mix('#141414', '#FFE600', t)
            : c === 'F' && t > 0.5
              ? '#FFFFFF'
              : null,
    )
    return gridSvg(cells, 0, sparks(frame))
  }
  return demonSvg(frame % 2 === 0).replace('</svg>', `${sparks(frame)}</svg>`)
}

let animTicker: { cancel: () => void } | undefined

// Lee si ultracode está encendido; al encenderse arranca la animación.
async function syncUltra($: EngineInterface) {
  let isOn = false
  try {
    isOn = (await $.settings.read({ key: 'ultracode' })) === true
  } catch {
    return
  }
  const prev = await read($, ultra)
  if (prev.isOn === isOn) return
  const now = await $.clock.now()
  await update($, ultra, () => ({ isOn, since: now }))
  if (isOn) {
    $.ui.toast('😈 Ultracode activado')
    animTicker?.cancel()
    animTicker = $.clock.every(ANIM_STEP_MS, () => $.ui.invalidate('ui.render'))
    $.clock.after(ANIM_MS + ANIM_STEP_MS, () => {
      animTicker?.cancel()
      animTicker = undefined
      $.ui.invalidate('ui.render')
    })
  }
}

// El dibujo del Claude de la sesión: normal, transformándose o endemoniado.
function mainSpriteSvg(u: Ultra, now: number, hat: string, hasHat = true) {
  if (!u.isOn) return robotSvg(hat, false, hasHat)
  const frame = Math.floor((now - u.since) / ANIM_STEP_MS)
  return frame < ANIM_FRAMES ? demonFrame(frame, hasHat ? hat : CLAUDE_BODY) : demonSvg()
}

// ---------- La laptop: la saca al empezar, teclea mientras trabaja y la guarda al terminar ----------

const LAPTOP_STEP_MS = 150
const TYPE_STEP_MS = 250
const LID = '#8A9099'
const LID_EDGE = '#C9CED6'
const KEYS = '#5F656D'

// 0 = sin laptop; 1–3 = sacándola o guardándola; 3 + tecleo = trabajando.
function laptopStage(isRunning: boolean, startedAt: number | undefined, endedAt: number | undefined, now: number) {
  if (isRunning && startedAt !== undefined) {
    const k = Math.floor((now - startedAt) / LAPTOP_STEP_MS)
    return { stage: Math.min(3, k + 1), isTyping: k >= 3 }
  }
  if (!isRunning && endedAt !== undefined) {
    const k = Math.floor((now - endedAt) / LAPTOP_STEP_MS)
    if (k >= 0 && k < 3) return { stage: 3 - k, isTyping: false }
  }
  return { stage: 0, isTyping: false }
}

function laptopRects(stage: number, isTyping: boolean, now: number, body: string) {
  if (stage <= 0) return ''
  const px = 3
  const r = (x: number, y: number, fill: string, w = 1, h = 1, op = 1) =>
    `<rect x="${x * px}" y="${y * px}" width="${w * px}" height="${h * px}" fill="${fill}"${op < 1 ? ` opacity="${op}"` : ''}/>`
  let out = ''
  // Base con el teclado, siempre en la fila de abajo.
  out += r(2, 9, KEYS, 10, 1)
  if (stage === 1) {
    // Cerrada, recién sacada.
    out += r(2, 8, LID, 10, 1)
    return out
  }
  // Tapa: a medio abrir (2) o abierta (3), vista por detrás.
  const top = stage === 2 ? 7 : 5
  out += r(3, top, LID, 8, 9 - top)
  out += r(3, top, LID_EDGE, 8, 1)
  out += r(6, top + (stage === 2 ? 1 : 2), LID_EDGE, 2, 1, 0.8)
  if (!isTyping) return out
  // Tecleando: las manos suben y bajan alternadas, y alguna tecla se ilumina.
  const tick = Math.floor(now / TYPE_STEP_MS)
  const leftUp = tick % 2 === 0
  out += r(1, leftUp ? 7 : 8, body) + r(2, 8, body)
  out += r(12, leftUp ? 8 : 7, body) + r(11, 8, body)
  const k1 = 3 + Math.floor(noise(tick * 3 + 1) * 8)
  const k2 = 3 + Math.floor(noise(tick * 5 + 2) * 8)
  out += r(k1, 9, '#E8EAED') + r(k2, 9, '#E8EAED', 1, 1, 0.6)
  // Brillo de la pantalla en la cara.
  out += r(3, 4, '#7FD1FF', 8, 1, 0.12 + (tick % 3) * 0.06)
  return out
}

function withLaptop(svg: string, l: { stage: number; isTyping: boolean }, now: number, body = CLAUDE_BODY) {
  if (l.stage <= 0) return svg
  return svg.replace(/<\/svg>$/, `${laptopRects(l.stage, l.isTyping, now, body)}</svg>`)
}

// ---------- Redibujo cada segundo mientras algo corre ----------

let ticker: { cancel: () => void } | undefined

async function syncTicker($: EngineInterface) {
  const list = await read($, agents)
  const tasks = await read($, bg)
  const m = await read($, main)
  const now = await $.clock.now()
  const putAway = LAPTOP_STEP_MS * 4
  const isPuttingAway =
    (m.lastEndedAt !== undefined && now - m.lastEndedAt < putAway) ||
    list.some(a => a.status !== 'running' && a.endedAt !== undefined && now - a.endedAt < putAway)
  const isAnyRunning =
    list.some(a => a.status === 'running') ||
    tasks.some(t => t.status === 'running') ||
    m.turnStartedAt !== undefined ||
    isPuttingAway
  if (isAnyRunning && !ticker) {
    ticker = $.clock.every(TYPE_STEP_MS, () => {
      $.ui.invalidate('ui.render')
      void syncTicker($)
    })
  } else if (!isAnyRunning && ticker) {
    ticker.cancel()
    ticker = undefined
  }
}

// ---------- Plan de la sesión principal ----------

type PlanCall = {
  items?: { content?: unknown; status?: unknown }[]
  advance?: boolean
  done?: number[]
  start?: number
}

function applyPlan(items: PlanItem[], call: PlanCall): PlanItem[] {
  let next = items
  if (Array.isArray(call.items)) {
    next = call.items.slice(0, 20).map(i => ({
      content: String(i?.content ?? '').slice(0, 120),
      status: i?.status === 'completed' || i?.status === 'in_progress' ? i.status : 'pending',
    }))
  }
  if (call.advance) {
    const cur = next.findIndex(i => i.status === 'in_progress')
    next = next.map((i, k) => (k === cur ? { ...i, status: 'completed' } : i))
    const nxt = next.findIndex((i, k) => k > cur && i.status === 'pending')
    if (nxt >= 0) next = next.map((i, k) => (k === nxt ? { ...i, status: 'in_progress' } : i))
  }
  if (Array.isArray(call.done)) {
    const set = new Set(call.done.map(n => n - 1))
    next = next.map((i, k) => (set.has(k) ? { ...i, status: 'completed' } : i))
  }
  if (typeof call.start === 'number') {
    const k0 = call.start - 1
    next = next.map((i, k) => (k === k0 ? { ...i, status: 'in_progress' } : i))
  }
  return next
}

function clip(text: string, n: number) {
  return text.length > n ? text.slice(0, n - 1) + '…' : text
}

// ---------- Avance para el widget del teléfono (ntfy.sh) ----------

// El canal sale de la variable de entorno PROGRESO_CANAL. Sin ella no se envía nada.
// Quien conoce el canal puede leer el avance: no lo escribas en el código.
const PUSH_EVERY_MS = 30_000
const PUSH_MAX_BYTES = 3500
const PUSH_STEPS = 20
const PUSH_AGENTS = 3

type PushState = {
  sesion: string
  plan: PlanItem[]
  flow: Flow | null
  agents: AgentRow[]
  main: MainUsage
  costo: number
  now: number
  isClosing: boolean
}

// Recorta por caracteres completos, para no partir un emoji.
function cut(text: string, n: number) {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim())
  return chars.length > n ? chars.slice(0, n - 1).join('') + '…' : chars.join('')
}

function pushBody(st: PushState) {
  const m = st.main
  const isWorking = !st.isClosing && (m.turnStartedAt !== undefined || st.agents.some(a => a.status === 'running'))
  const f = st.flow
  const steps =
    st.plan.length > 0
      ? st.plan.map(i => ({ t: i.content, e: i.status === 'completed' ? 2 : i.status === 'in_progress' ? 1 : 0 }))
      : f
        ? [{ t: f.phase ? `${f.title} · ${f.phase}` : f.title, e: f.done >= f.total ? 2 : 1 }]
        : []
  const total = st.plan.length > 0 ? st.plan.length : (f?.total ?? 0)
  const hechas = st.plan.length > 0 ? st.plan.filter(i => i.status === 'completed').length : (f?.done ?? 0)
  // Primero los que corren; después, los que terminaron hace menos.
  const crew = [...st.agents]
    .sort((a, b) => {
      const ra = a.status === 'running' ? 1 : 0
      const rb = b.status === 'running' ? 1 : 0
      return rb - ra || (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt)
    })
    .slice(0, PUSH_AGENTS)
  const build = (max: number) =>
    JSON.stringify({
      sesion: cut(st.sesion, 48),
      estado: isWorking ? 'trabajando' : hechas < total ? 'espera' : 'listo',
      hechas,
      total,
      pasos: steps.slice(0, PUSH_STEPS).map(i => ({ t: cut(i.t, max), e: i.e })),
      agentes: crew.map(a => ({
        t: cut(a.description, max),
        h: a.stepDone,
        n: a.stepTotal,
        fin: a.status !== 'running',
      })),
      costo: Math.round(st.costo * 100) / 100,
      tokens:
        m.inputTokens + m.outputTokens + m.cacheReadTokens + m.cacheWriteTokens +
        st.agents.reduce((n, a) => n + totalTokens(a), 0),
      activoMs: Math.round(m.activeMs + (m.turnStartedAt !== undefined ? Math.max(0, st.now - m.turnStartedAt) : 0)),
    })
  // Si no cabe, se acortan los textos; con 12 caracteres siempre cabe.
  for (const max of [48, 36, 24]) {
    const body = build(max)
    if (new TextEncoder().encode(body).length <= PUSH_MAX_BYTES) return body
  }
  return build(12)
}

let pushTimer: { cancel: () => void } | undefined
let pushedAt = -Infinity
let pushedBody = ''

async function pushChannel($: EngineInterface) {
  const name = ((await $.env.get('PROGRESO_CANAL')) ?? '').trim()
  return /^[-_A-Za-z0-9]{1,64}$/.test(name) ? name : undefined
}

// Envía el estado de este momento. Un fallo de red se ignora: el siguiente cambio vuelve a intentarlo.
async function sendPush($: EngineInterface, isClosing = false) {
  try {
    const channel = await pushChannel($)
    if (!channel) return
    const list = await read($, agents)
    const m = await read($, main)
    let costo = m.costUsd + list.reduce((n, a) => n + a.costUsd, 0)
    try {
      costo = (await $.session.usage()).cost?.usd ?? costo
    } catch {
      // Sin el total de /cost queda el de la tabla.
    }
    const root = (await $.session.root()).replace(/[\\/]+$/, '')
    const body = pushBody({
      sesion: root.slice(Math.max(root.lastIndexOf('/'), root.lastIndexOf('\\')) + 1) || root,
      plan: await read($, plan),
      flow: await read($, flow),
      agents: list,
      main: m,
      costo,
      now: await $.clock.now(),
      isClosing,
    })
    if (body === pushedBody) return
    const sent = await $.http.fetch(`https://ntfy.sh/${channel}`, {
      method: 'POST',
      headers: { 'X-Priority': 'min' },
      body,
      timeoutMs: isClosing ? 3_000 : 10_000,
    })
    if (sent.ok) pushedBody = body
  } catch {
    // Sin red o con ntfy caído, la sesión sigue igual.
  }
}

// Pide un envío: ya, o al cumplirse los 30 s del anterior. El estado se lee al enviar, así que sale el último.
async function requestPush($: EngineInterface) {
  try {
    if (pushTimer || !(await pushChannel($))) return
    const now = await $.clock.now()
    if (pushTimer) return
    const wait = Math.max(0, pushedAt + PUSH_EVERY_MS - now)
    if (wait === 0) {
      pushedAt = now
      await sendPush($)
      return
    }
    pushedAt = now + wait
    pushTimer = $.clock.after(wait, () => {
      pushTimer = undefined
      void sendPush($)
    })
  } catch {
    // El envío nunca frena la sesión.
  }
}

// ---------- Tareas en segundo plano ----------

const BG_ICON: Record<BgKind, string> = { shell: '⌁', monitor: '◉', workflow: '⇶', other: '•' }
const BG_LABEL: Record<BgKind, string> = { shell: 'comando', monitor: 'monitor', workflow: 'flujo', other: 'tarea' }

function bgKindOf(type: string): BgKind {
  if (/shell|bash|powershell/i.test(type)) return 'shell'
  if (/monitor|mcp/i.test(type)) return 'monitor'
  if (/workflow/i.test(type)) return 'workflow'
  return 'other'
}

function bgIdOf(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return undefined
  const r = result as { backgroundTaskId?: unknown; taskId?: unknown }
  const id = r.backgroundTaskId ?? r.taskId
  return typeof id === 'string' && id ? id : undefined
}

async function addBg($: EngineInterface, task: BgTask) {
  await update($, bg, list => [...list.filter(t => t.id !== task.id), task].slice(-30))
  await syncTicker($)
}

async function endBg($: EngineInterface, ids: Set<string>, status: 'done' | 'stopped') {
  const now = await $.clock.now()
  await update($, bg, list =>
    list.map(t => (t.status === 'running' && ids.has(t.id) ? { ...t, status, endedAt: now } : t)),
  )
  await syncTicker($)
}

const STEP_HINT =
  '\n\n(Opcional: si tu tarea tiene varios pasos, reporta tu avance con la herramienta ' +
  `${TOOL_STEP_FULL} pasando done, total y una nota corta del paso actual.)`

let ultraPoll: { cancel: () => void } | undefined

export const register: Register = on => {
  let isPaneOpen = false
  ultraPoll?.cancel()
  ultraPoll = undefined
  animTicker?.cancel()
  animTicker = undefined
  ticker = undefined
  pushTimer?.cancel()
  pushTimer = undefined

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'agentes', description: 'Abre o cierra el panel de subagentes' })
    await $.tool.register({
      name: 'progress',
      description:
        'Reporta el progreso de una tarea de varios pasos para mostrarlo en una barra sobre el prompt. ' +
        'Llámala al empezar (title y total), al terminar cada paso (done) y al cambiar de fase. ' +
        'En planned puedes listar subagentes que piensas lanzar más adelante. Pasa total = 0 para quitar la barra.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Nombre corto de la tarea' },
          phase: { type: 'string', description: 'Fase o paso actual' },
          done: { type: 'number', description: 'Pasos terminados' },
          total: { type: 'number', description: 'Pasos planeados' },
          planned: {
            type: 'array',
            description: 'Subagentes planeados que aún no se lanzan',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                model: { type: 'string' },
                effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
                after: { type: 'string', description: 'De qué pasos depende, p. ej. "1, 2, 3"' },
              },
              required: ['title'],
            },
          },
        },
        required: ['done', 'total'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'step',
      description:
        'Para subagentes: reporta tu avance (done de total) y una nota corta del paso actual. Se muestra en el panel de agentes.',
      inputSchema: {
        type: 'object',
        properties: {
          done: { type: 'number' },
          total: { type: 'number' },
          note: { type: 'string', description: 'Paso actual, pocas palabras' },
        },
        required: ['done', 'total'],
      },
      isDeferred: false,
    })
    await syncTicker($)
    await syncUltra($)
    ultraPoll?.cancel()
    ultraPoll = $.clock.every(2000, () => void syncUltra($))
    return next(e)
  })

  // Al cerrar la sesión sale el último estado sin esperar los 30 s: después ya no habría quien lo envíe.
  on('session.end', async ($, e, next) => {
    if (e.reason !== 'clear' && pushedAt > -Infinity) {
      pushTimer?.cancel()
      pushTimer = undefined
      await sendPush($, true)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // Ajustes que cambian (por ejemplo el interruptor de Ultracode del menú de esfuerzo).
  on('settings.read', async ($, e, next) => {
    const merged = await next(e)
    const isOn = (merged as { ultracode?: unknown } | undefined)?.ultracode === true
    const prev = await read($, ultra)
    if (prev.isOn !== isOn) void syncUltra($)
    return merged
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'agentes' }, async $ => {
    if (isPaneOpen) {
      await $.ui.close({ id: PANE })
      isPaneOpen = false
      return { text: 'Panel de agentes cerrado.' }
    }
    await $.ui.open({ id: PANE, title: PANE_TITLE })
    isPaneOpen = true
    return { text: 'Panel de agentes abierto.' }
  })

  on('ui.close', ($, e, next) => {
    if (e.id === PANE) isPaneOpen = false
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.run', { tool: TOOL_PROGRESS_FULL }, async ($, e) => {
    if (e.agentId !== undefined) {
      return { result: 'Ignorado: solo la sesión principal reporta el progreso general. Usa step.' }
    }
    const input = e as unknown as Partial<Flow>
    const total = Math.max(0, Math.floor(Number(input.total ?? 0)))
    if (total === 0) {
      await update($, flow, () => null)
      void requestPush($)
      return { result: 'Barra de progreso quitada.' }
    }
    const planned: Planned[] | undefined = Array.isArray(input.planned)
      ? input.planned
          .filter(p => p && typeof p.title === 'string')
          .slice(0, 10)
          .map(p => ({ title: p.title, model: p.model, effort: p.effort, after: p.after }))
      : undefined
    await update($, flow, prev => ({
      title: input.title ?? prev?.title ?? 'Tarea',
      phase: input.phase ?? prev?.phase ?? '',
      done: Math.min(total, Math.max(0, Math.floor(Number(input.done ?? 0)))),
      total,
      planned: planned ?? prev?.planned ?? [],
    }))
    await update($, isBandHidden, () => false)
    void requestPush($)
    return { result: 'Progreso actualizado.' }
  })

  on('tool.run', { tool: TOOL_STEP_FULL }, async ($, e) => {
    const id = e.agentId
    if (id === undefined) return { result: 'step es para subagentes; la sesión principal usa progress.' }
    const input = e as unknown as { done?: number; total?: number; note?: string }
    const total = Math.max(0, Math.floor(Number(input.total ?? 0)))
    const done = Math.min(total, Math.max(0, Math.floor(Number(input.done ?? 0))))
    await update($, agents, list =>
      list.map(a =>
        a.id === id ? { ...a, stepDone: done, stepTotal: total, stepNote: String(input.note ?? '').slice(0, 60) } : a,
      ),
    )
    void requestPush($)
    return { result: 'Avance registrado.' }
  })

  on('agent.spawn', async ($, e, next) => {
    const started = await $.clock.now()
    const ran = await next({ ...e, prompt: e.prompt + STEP_HINT })
    if (ran.agentId) {
      const row: AgentRow = {
        id: ran.agentId,
        description: e.description || e.subagentType,
        type: e.subagentType,
        model: ran.model,
        status: 'running',
        startedAt: started,
        stepDone: 0,
        stepTotal: 0,
        stepNote: '',
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0,
      }
      await update($, agents, list => [...list.filter(a => a.id !== row.id), row].slice(-50))
      // Si el modelo lo había anunciado como planeado, ya no lo está.
      await update($, flow, f =>
        f ? { ...f, planned: f.planned.filter(p => p.title.toLowerCase() !== row.description.toLowerCase()) } : f,
      )
      await syncTicker($)
      void requestPush($)
    }
    return ran
  }).catch(($, e, next) => next(e))

  // Captura el modelo y el esfuerzo con que corre cada subagente.
  on('turn.step', async function* ($, e, next) {
    stepsByTurn.set(e.turnId, (stepsByTurn.get(e.turnId) ?? 0) + 1)
    if (e.agentId !== undefined) {
      const id = e.agentId
      const effort = e.effort === undefined ? undefined : String(e.effort)
      await update($, agents, list =>
        list.map(a => (a.id === id && (a.effort !== effort || a.model !== e.model) ? { ...a, effort, model: e.model } : a)),
      )
    } else {
      const effort = e.effort === undefined ? undefined : String(e.effort)
      await update($, main, m => (m.model === e.model && m.effort === effort ? m : { ...m, model: e.model, effort }))
    }
    return yield* next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const now = await $.clock.now()
      await update($, main, m => ({ ...m, turnStartedAt: now }))
      await syncTicker($)
    }
    if (e.agentId !== undefined) {
      const id = e.agentId
      await update($, agents, list =>
        list.map(a => (a.id === id && a.status !== 'running' ? { ...a, status: 'running', endedAt: undefined } : a)),
      )
      await syncTicker($)
    }
    void requestPush($)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const ran = await next(e)
    const requests = stepsByTurn.get(e.turnId) ?? 1
    stepsByTurn.delete(e.turnId)
    if (e.agentId === undefined) {
      const u = e.usage
      const durationMs = e.durationMs
      const endedNow = await $.clock.now()
      await update($, main, m => {
        const model = u?.model ?? m.model
        const add = usageOf(u)
        return {
          ...m,
          model,
          inputTokens: m.inputTokens + add.input,
          outputTokens: m.outputTokens + add.output,
          cacheReadTokens: m.cacheReadTokens + add.cacheRead,
          cacheWriteTokens: m.cacheWriteTokens + add.cacheWrite,
          costUsd: m.costUsd + costOf(model || 'opus', add, requests),
          activeMs: m.activeMs + Math.max(0, durationMs),
          turnStartedAt: undefined,
          lastEndedAt: endedNow,
        }
      })
      await syncTicker($)
      void requestPush($)
      return ran
    }
    const id = e.agentId
    const now = await $.clock.now()
    const usage = e.usage
    const status: AgentStatusRow = e.reason === 'aborted' ? 'stopped' : e.reason === 'answer' ? 'done' : 'failed'
    await update($, agents, list =>
      list.map(a => {
        if (a.id !== id) return a
        const model = usage?.model ?? a.model
        const add = usageOf(usage)
        return {
          ...a,
          model,
          status,
          endedAt: now,
          stepDone: status === 'done' && a.stepTotal > 0 ? a.stepTotal : a.stepDone,
          inputTokens: a.inputTokens + add.input,
          outputTokens: a.outputTokens + add.output,
          cacheReadTokens: a.cacheReadTokens + add.cacheRead,
          cacheWriteTokens: a.cacheWriteTokens + add.cacheWrite,
          costUsd: a.costUsd + costOf(model, add, requests),
        }
      }),
    )
    await syncTicker($)
    void requestPush($)
    return ran
  })

  // ---------- Plan de la sesión principal (lista de tareas de la app o TodoWrite) ----------

  on('tool.call', { tool: 'mcp__ccd_turn__update_plan' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId === undefined && ran.deny === undefined && !ran.isError) {
      const call = e as unknown as PlanCall
      await update($, plan, items => applyPlan(items, call))
      if (Array.isArray(call.items)) {
        // Un plan nuevo reemplaza lo que quedó de un progreso anterior (título y planeados).
        await update($, flow, () => null)
        await update($, isBandHidden, () => false)
      }
      void requestPush($)
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'mcp__ccd_turn__wrap_up' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId === undefined && ran.deny === undefined && !ran.isError) {
      await update($, plan, items => items.map(i => ({ ...i, status: 'completed' })))
      void requestPush($)
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId === undefined && ran.deny === undefined && !ran.isError) {
      const todos = (e as unknown as { todos?: PlanCall['items'] }).todos
      await update($, plan, items => applyPlan(items, { items: todos }))
      await update($, isBandHidden, () => false)
      void requestPush($)
    }
    return ran
  }).catch(($, e, next) => next(e))

  // ---------- Tareas en segundo plano ----------

  for (const tool of ['Bash', 'PowerShell', 'Monitor'] as const) {
    on('tool.call', { tool }, async ($, e, next) => {
      const started = await $.clock.now()
      const ran = await next(e)
      if (ran.deny === undefined && !ran.isError) {
        const id = bgIdOf(ran.result)
        if (id) {
          const input = e as unknown as { description?: string; command?: string }
          await addBg($, {
            id,
            kind: tool === 'Monitor' ? 'monitor' : 'shell',
            description: clip(input.description || input.command || tool, 80),
            status: 'running',
            startedAt: started,
          })
        }
      }
      return ran
    }).catch(($, e, next) => next(e))
  }

  on('tool.call', { tool: 'TaskStop' }, async ($, e, next) => {
    const ran = await next(e)
    const input = e as unknown as { task_id?: string; shell_id?: string }
    const id = input.task_id ?? input.shell_id
    if (id && ran.deny === undefined && !ran.isError) await endBg($, new Set([id]), 'stopped')
    return ran
  }).catch(($, e, next) => next(e))

  // Al final de cada turno la app dice qué trabajo sigue en curso: lo que ya no está, terminó.
  on('classic.Stop', async ($, e, next) => {
    const ran = await next(e)
    const inFlight = (e as unknown as { background_tasks?: { id: string; type: string; description: string }[] })
      .background_tasks
    if (Array.isArray(inFlight)) {
      const alive = new Set(inFlight.map(t => t.id))
      const known = await read($, bg)
      const gone = new Set(known.filter(t => t.status === 'running' && !alive.has(t.id)).map(t => t.id))
      if (gone.size > 0) await endBg($, gone, 'done')
      const now = await $.clock.now()
      for (const t of inFlight) {
        if (/subagent|agent/i.test(t.type) || known.some(k => k.id === t.id)) continue
        await addBg($, {
          id: t.id,
          kind: bgKindOf(t.type),
          description: clip(t.description || t.type, 80),
          status: 'running',
          startedAt: now,
        })
      }
    }
    return ran
  }).catch(($, e, next) => next(e))

  // ---------- Barra sobre el prompt ----------

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isBandHidden))) return next(e)
    const f0 = await read($, flow)
    const items = await read($, plan)
    const tasks = await read($, bg)
    const list = await read($, agents)
    const ultraState = await read($, ultra)
    const mBand = await read($, main)
    const now = await $.clock.now()
    const running = list.filter(a => a.status === 'running').length
    const bgRunning = tasks.filter(t => t.status === 'running').length
    const current = items.find(i => i.status === 'in_progress')
    const isPlanDone = items.length > 0 && items.every(i => i.status === 'completed')
    const f: Flow | null =
      items.length > 0
        ? {
            title: isPlanDone ? 'Listo' : clip(current?.content ?? 'Sesión principal', 34),
            phase: '',
            done: items.filter(i => i.status === 'completed').length,
            total: items.length,
            planned: f0?.planned ?? [],
          }
        : f0
    if (!f && running === 0 && bgRunning === 0) return next(e)

    const els = $.ui.resolve(e)
    const { Box, Button, Text } = els
    const Svg = 'Svg' in els ? els.Svg : undefined
    const done = f?.done ?? 0
    const total = f?.total ?? 0
    const pct = total > 0 ? Math.round((done / total) * 100) : 0
    const crew = list.length + (f?.planned.length ?? 0) + tasks.length
    const openPane = async () => {
      await $.ui.open({ id: PANE, title: PANE_TITLE })
      isPaneOpen = true
    }

    return (
      <Box
        flexDirection="row"
        alignItems="center"
        gap={2}
        paddingX={2}
        paddingY={1}
        borderStyle="round"
        borderColor="#e8793a"
      >
        {Svg ? (
          <Svg
            source={dotSvg(isPlanDone ? '#3fb68b' : '#9d8cff')}
            alt={isPlanDone ? 'Terminado' : 'En curso'}
            width={12}
            height={12}
          />
        ) : (
          <Text color="#9d8cff">●</Text>
        )}
        <Box flexShrink={0}>
          <Text bold size="heading">
            {f?.title ?? 'Subagentes'}
          </Text>
        </Box>
        {!f && (
          <Text dimColor>
            {running > 0 ? `${running} ${running === 1 ? 'subagente' : 'subagentes'}` : ''}
            {running > 0 && bgRunning > 0 ? ' · ' : ''}
            {bgRunning > 0 ? `${bgRunning} en segundo plano` : ''}
          </Text>
        )}
        {f && (
          <Box flexGrow={1}>
            {Svg ? (
              <Svg
                source={pixelBarSvg(done, total, `Tareas ${done}/${total}`)}
                alt={`Tareas ${done} de ${total}`}
              />
            ) : (
              <Text>
                {'█'.repeat(Math.round((pct / 100) * 16)) + '░'.repeat(16 - Math.round((pct / 100) * 16))} Tareas{' '}
                {done}/{total}
              </Text>
            )}
          </Box>
        )}
        {f && <Text dimColor>{pct}%</Text>}
        {f && bgRunning > 0 && <Text dimColor>⌁{bgRunning}</Text>}
        {Svg && (
          <Svg
            source={withLaptop(
              mainSpriteSvg(ultraState, now, CLAUDE_BODY, false),
              laptopStage(
                mBand.turnStartedAt !== undefined || running > 0,
                mBand.turnStartedAt ?? list.find(a => a.status === 'running')?.startedAt,
                mBand.lastEndedAt,
                now,
              ),
              now,
              ultraState.isOn ? DEMON_BODY : CLAUDE_BODY,
            )}
            alt={ultraState.isOn ? 'Ultracode' : 'Equipo'}
            width={42}
            height={30}
          />
        )}
        <Button key="tripulacion" label={`×${crew}`} plain onPress={openPane} />
        <Button key="ocultar" label="✕" plain role="dismiss" onPress={() => update($, isBandHidden, () => true)} />
      </Box>
    )
  })

  // ---------- Panel de agentes ----------

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Button, Text, Progress } = els
    const Svg = 'Svg' in els ? els.Svg : undefined
    const list = await read($, agents)
    const f = await read($, flow)
    const items = await read($, plan)
    const tasks = await read($, bg)
    const isCollapsed = await read($, isFinishedCollapsed)
    const m = await read($, main)
    const ultraState = await read($, ultra)
    const now = await $.clock.now()
    const mainMs = m.activeMs + (m.turnStartedAt !== undefined ? now - m.turnStartedAt : 0)
    const current = items.find(i => i.status === 'in_progress')
    const mainRow: AgentRow = {
      id: 'principal',
      description: ultraState.isOn ? 'Sesión principal · 😈 Ultracode' : 'Sesión principal',
      type: 'principal',
      model: m.model || 'opus',
      effort: m.effort,
      status: m.turnStartedAt !== undefined ? 'running' : 'done',
      startedAt: now - mainMs,
      endedAt: now,
      stepDone: items.filter(i => i.status === 'completed').length,
      stepTotal: items.length,
      stepNote: current?.content ?? '',
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      cacheReadTokens: m.cacheReadTokens,
      cacheWriteTokens: m.cacheWriteTokens,
      costUsd: m.costUsd,
    }
    const hasMain = mainMs > 0 || m.inputTokens + m.outputTokens > 0

    const runningRows = list.filter(a => a.status === 'running')
    const finishedRows = list.filter(a => a.status !== 'running')
    const planned = f?.planned ?? []

    const cost = m.costUsd + list.reduce((s, a) => s + a.costUsd, 0)
    // El total que lleva Claude Code (el mismo de /cost), desde que empezó la sesión.
    let engineCost: number | undefined
    try {
      engineCost = (await $.session.usage()).cost?.usd
    } catch {
      engineCost = undefined
    }
    const toks = totalTokens(mainRow) + list.reduce((s, a) => s + totalTokens(a), 0)
    const first = list.reduce((m, a) => Math.min(m, a.startedAt), Infinity)
    const last = list.reduce((m, a) => Math.max(m, a.endedAt ?? now), 0)
    const span = Number.isFinite(first) ? last - first : 0

    const stat = (label: string, value: string) => (
      <Box key={label} flexDirection="column" flexGrow={1} padding={1} borderStyle="round" backgroundColor="#1f1f1f">
        <Text dimColor size="footnote">
          {label}
        </Text>
        <Text bold size="heading" tabular>
          {value}
        </Text>
      </Box>
    )

    const statusIcon = (s: AgentStatusRow) =>
      s === 'running' ? (
        <Text color="#3fb68b">●</Text>
      ) : s === 'done' ? (
        <Text color="#3fb68b">✓</Text>
      ) : s === 'failed' ? (
        <Text color="#e5534b">✗</Text>
      ) : (
        <Text dimColor>■</Text>
      )

    const agentRow = (a: AgentRow) => {
      const tone = toneOf(a.effort)
      const hasSteps = a.stepTotal > 0
      const value = hasSteps ? a.stepDone : a.status === 'running' ? 0 : 1
      const max = hasSteps ? a.stepTotal : 1
      return (
        <Box key={a.id} flexDirection="column" paddingY={1} gap={0}>
          <Box flexDirection="row" alignItems="center" gap={2}>
            {Svg && (
              <Svg
                source={
                  a.id === 'principal'
                    ? withLaptop(
                        mainSpriteSvg(ultraState, now, tone.color),
                        laptopStage(m.turnStartedAt !== undefined, m.turnStartedAt, m.lastEndedAt, now),
                        now,
                        ultraState.isOn ? DEMON_BODY : CLAUDE_BODY,
                      )
                    : withLaptop(robotSvg(tone.color), laptopStage(a.status === 'running', a.startedAt, a.endedAt, now), now)
                }
                alt={a.id === 'principal' && ultraState.isOn ? 'Sesión principal en Ultracode' : `Agente ${tone.label}`}
                width={42}
                height={30}
              />
            )}
            <Box flexDirection="column" flexGrow={1}>
              <Text bold wrap="truncate">
                {a.description}
              </Text>
              <Text>
                <Text color={tone.color}>{tone.label}</Text>
                <Text dimColor>
                  {' '}
                  {prettyModel(a.model)}
                  {a.effort ? ` · ${a.effort}` : ''} · {a.type}
                </Text>
              </Text>
            </Box>
            {statusIcon(a.status)}
          </Box>
          <Box flexDirection="row" justifyContent="space-between">
            <Text size="footnote">
              {hasSteps ? `${a.stepDone}/${a.stepTotal}` : a.status === 'running' ? 'trabajando' : 'listo'}
              {a.stepNote ? ` · ${a.stepNote}` : ''}
            </Text>
            <Text dimColor size="footnote" tabular>
              {tokens(totalTokens(a))} {money(a.costUsd)} {clock((a.endedAt ?? now) - a.startedAt)}
            </Text>
          </Box>
          {Svg ? (
            <Svg source={thinBarSvg(value / max, tone.color)} alt={`Avance ${Math.round((value / max) * 100)}%`} />
          ) : (
            <Progress label={a.description} value={value} max={max} color={tone.color} />
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1} padding={1}>
        <Text bold size="title">
          {items.length > 0
            ? items.every(i => i.status === 'completed')
              ? 'Listo'
              : (items.find(i => i.status === 'in_progress')?.content ?? 'Sesión principal')
            : (f?.title ?? 'Subagentes')}
        </Text>
        <Box flexDirection="row" gap={1}>
          {stat(engineCost !== undefined ? 'Costo (/cost)' : 'Costo', money(engineCost ?? cost))}
          {stat('Tokens', tokens(toks))}
          {stat('Tiempo', clock(Math.max(span, mainMs)))}
        </Box>

        {(items.length > 0 || hasMain) && (
          <Box flexDirection="column">
            <Text dimColor>
              Sesión principal{items.length > 0 ? ` · ${items.filter(i => i.status === 'completed').length}/${items.length}` : ''}
            </Text>
            {hasMain && agentRow(mainRow)}
            {items.map((i, k) => (
              <Box key={`paso-${k}`} flexDirection="row" gap={1}>
                <Text
                  color={i.status === 'completed' ? '#3fb68b' : i.status === 'in_progress' ? '#9d8cff' : undefined}
                  dimColor={i.status === 'pending'}
                >
                  {i.status === 'completed' ? '✓' : i.status === 'in_progress' ? '●' : '○'}
                </Text>
                <Text dimColor={i.status !== 'in_progress'} bold={i.status === 'in_progress'}>
                  {i.content}
                </Text>
              </Box>
            ))}
          </Box>
        )}

        {tasks.length > 0 && (
          <Box flexDirection="column">
            <Box flexDirection="row" justifyContent="space-between" alignItems="center">
              <Text dimColor>En segundo plano · {tasks.filter(t => t.status === 'running').length}</Text>
              {tasks.some(t => t.status !== 'running') && (
                <Button
                  key="limpiar-bg"
                  plain
                  dimColor
                  label="Limpiar"
                  onPress={() => update($, bg, l => l.filter(t => t.status === 'running'))}
                />
              )}
            </Box>
            {[...tasks].reverse().map(t => (
              <Box key={`bg-${t.id}`} flexDirection="row" alignItems="center" gap={1} paddingY={1}>
                <Text color={t.status === 'running' ? '#9d8cff' : undefined} dimColor={t.status !== 'running'}>
                  {BG_ICON[t.kind]}
                </Text>
                <Box flexDirection="column" flexGrow={1}>
                  <Text bold={t.status === 'running'} dimColor={t.status !== 'running'} wrap="truncate">
                    {t.description}
                  </Text>
                  <Text dimColor size="footnote">
                    {BG_LABEL[t.kind]} · {t.status === 'running' ? 'corriendo' : t.status === 'done' ? 'terminó' : 'detenido'} ·{' '}
                    {clock((t.endedAt ?? now) - t.startedAt)}
                  </Text>
                </Box>
                {t.status === 'running' ? (
                  <Text color="#3fb68b">●</Text>
                ) : t.status === 'done' ? (
                  <Text color="#3fb68b">✓</Text>
                ) : (
                  <Text dimColor>■</Text>
                )}
              </Box>
            ))}
          </Box>
        )}

        {list.length === 0 && planned.length === 0 && items.length === 0 && tasks.length === 0 && (
          <Text dimColor>Todavía no hay subagentes en esta sesión.</Text>
        )}

        {runningRows.length > 0 && (
          <Box flexDirection="column">
            <Text dimColor>Corriendo · {runningRows.length}</Text>
            {runningRows.map(agentRow)}
          </Box>
        )}

        {finishedRows.length > 0 && (
          <Box flexDirection="column">
            <Box flexDirection="row" justifyContent="space-between" alignItems="center">
              <Button
                key="plegar"
                plain
                label={`${isCollapsed ? '▸' : '▾'} Terminados · ${finishedRows.length}`}
                onPress={() => update($, isFinishedCollapsed, v => !v)}
              />
              <Button
                key="limpiar"
                plain
                dimColor
                label="Limpiar"
                onPress={() => update($, agents, l => l.filter(a => a.status === 'running'))}
              />
            </Box>
            {!isCollapsed && [...finishedRows].reverse().map(agentRow)}
          </Box>
        )}

        {planned.length > 0 && (
          <Box flexDirection="column">
            <Text dimColor>Planeados · {planned.length}</Text>
            {planned.map((p, i) => {
              const tone = toneOf(p.effort)
              return (
                <Box key={`plan-${i}`} flexDirection="row" alignItems="center" gap={2} paddingY={1}>
                  {Svg && <Svg source={robotSvg('#5a4a3e', true)} alt="Agente planeado" width={42} height={30} />}
                  <Box flexDirection="column" flexGrow={1}>
                    <Text bold dimColor wrap="truncate">
                      {i + 1 + runningRows.length + finishedRows.length}. {p.title}
                    </Text>
                    <Text>
                      <Text color={tone.color}>{tone.label}</Text>
                      <Text dimColor>
                        {p.model ? ` ${prettyModel(p.model)}` : ''}
                        {p.effort ? ` · ${p.effort}` : ''}
                        {p.after ? ` · después de ${p.after}` : ''}
                      </Text>
                    </Text>
                  </Box>
                  <Text dimColor>◷</Text>
                </Box>
              )
            })}
          </Box>
        )}
      </Box>
    )
  })
}
