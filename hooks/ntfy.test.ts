import { expect, mock, test } from 'claude-code/testing'

const PLAN = 'mcp__ccd_turn__update_plan'
type Sent = { url: string; method?: string; headers?: Record<string, string>; body: string; at: number }

// Lo que hay debajo del mod: reloj, red, entorno y sesión simulados.
function world(on: any, channel: string | undefined, answer: () => unknown = () => ({ value: { status: 200, ok: true, headers: {}, text: '' } })) {
  const clock = mock.clock(on, { now: 1_000_000 })
  const sent: Sent[] = []
  on('env.get', () => ({ value: channel }))
  on('session.root', () => ({ value: 'D:\\Proyectos\\mi-proyecto' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 2.3712 } } }))
  on('http.fetch', (_: unknown, e: any) => {
    sent.push({ url: e.url, ...e.init, at: clock.now() })
    return answer()
  })
  on('tool.call', () => ({ result: {} }))
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.spawn', (_: unknown, e: any) => ({ model: 'claude-haiku-5-5', agentId: e.tool_use_id }))
  return { clock, sent, last: () => JSON.parse(sent[sent.length - 1]!.body) }
}
const items = (...status: string[]) => status.map((s, i) => ({ content: `Paso ${i + 1}`, status: s }))
const usage = {
  input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0, model: 'claude-opus-5-5',
}
const end = (turnId: string, agentId?: string) =>
  ({ turnId, agentId, answer: '', durationMs: 60_000, isAborted: false, reason: 'answer', usage }) as any

test('sin PROGRESO_CANAL no se envía nada', async ($, on) => {
  const w = world(on, undefined)
  await $.turn.start({ text: 'x', turnId: 't1' })
  await $.tool.call({ tool: PLAN, items: items('in_progress') } as any)
  await w.clock.advance(120_000)
  expect(w.sent).toHaveLength(0)
})

test('un canal con caracteres inválidos no se usa', async ($, on) => {
  const w = world(on, 'otro/../canal')
  await $.turn.start({ text: 'x', turnId: 't1' })
  await w.clock.advance(60_000)
  expect(w.sent).toHaveLength(0)
})

test('formato, 30 s entre envíos y siempre el último estado', async ($, on) => {
  const w = world(on, 'canal-de-prueba')
  await $.turn.start({ text: 'x', turnId: 't1' })
  await w.clock.settle()
  expect(w.sent).toHaveLength(1)
  expect(w.sent[0]).toMatchObject({ url: 'https://ntfy.sh/canal-de-prueba', method: 'POST', headers: { 'X-Priority': 'min' } })

  // Tres cambios seguidos: un solo envío, con el último.
  await $.tool.call({ tool: PLAN, items: items('in_progress', 'pending', 'pending') } as any)
  await $.tool.call({ tool: PLAN, advance: true } as any)
  await $.tool.call({ tool: PLAN, advance: true } as any)
  await w.clock.advance(29_000)
  expect(w.sent).toHaveLength(1)
  await w.clock.advance(1_000)
  expect(w.sent).toHaveLength(2)
  expect(w.last()).toEqual({
    sesion: 'mi-proyecto', estado: 'trabajando', hechas: 2, total: 3,
    pasos: [{ t: 'Paso 1', e: 2 }, { t: 'Paso 2', e: 2 }, { t: 'Paso 3', e: 1 }],
    agentes: [], costo: 2.37, tokens: 0, activoMs: 30_000,
  })

  // Termina el turno con un pendiente; luego se completa el plan.
  await $.turn.complete(end('t1'))
  await w.clock.advance(30_000)
  expect(w.last()).toMatchObject({ estado: 'espera', tokens: 3500, activoMs: 60_000 })
  await $.tool.call({ tool: PLAN, done: [3] } as any)
  await w.clock.advance(30_000)
  expect(w.last()).toMatchObject({ estado: 'listo', hechas: 3, total: 3 })

  for (let i = 1; i < w.sent.length; i++) expect(w.sent[i]!.at - w.sent[i - 1]!.at >= 30_000).toBe(true)
  const n = w.sent.length
  await w.clock.advance(300_000)
  expect(w.sent).toHaveLength(n)
})

test('máximo 3 agentes, primero los que corren', async ($, on) => {
  const w = world(on, 'canal-de-prueba')
  for (const id of ['a', 'b', 'c', 'd']) {
    await $.agent.spawn({ tool_use_id: id, prompt: 'x', description: `Agente ${id}`, subagentType: 'general-purpose' } as any)
    await w.clock.advance(1_000)
  }
  await $.turn.complete(end('ta', 'd'))
  await w.clock.advance(30_000)
  const { agentes, estado } = w.last()
  expect(estado).toBe('trabajando')
  expect(agentes.map((a: any) => a.fin)).toEqual([false, false, false])
  await $.turn.complete(end('tb', 'a'))
  await w.clock.advance(30_000)
  expect(w.last().agentes.map((a: any) => a.t)).toEqual(['Agente c', 'Agente b', 'Agente a'])
})

test('nunca pasa de 3500 bytes ni de 48 caracteres por paso', async ($, on) => {
  const w = world(on, 'canal-de-prueba')
  for (const text of ['ñandú "comillas" '.repeat(10), '😀'.repeat(60), 'a'.repeat(120)]) {
    await $.tool.call({ tool: PLAN, items: Array.from({ length: 20 }, () => ({ content: text, status: 'pending' })) } as any)
    await w.clock.advance(30_000)
    expect(new TextEncoder().encode(w.sent[w.sent.length - 1]!.body).length <= 3500).toBe(true)
    expect(w.last().pasos).toHaveLength(20)
    expect(w.last().pasos.every((p: any) => Array.from(p.t).length <= 48 && !p.t.includes('\uFFFD'))).toBe(true)
  }
})

test('si la red falla, el turno sigue y el siguiente cambio reintenta', async ($, on) => {
  const w = world(on, 'canal-de-prueba', () => {
    throw new Error('sin red')
  })
  expect(await $.turn.start({ text: 'x', turnId: 't1' })).toEqual({ turnId: 't1' })
  await $.turn.complete(end('t1'))
  await w.clock.advance(30_000)
  expect(w.sent).toHaveLength(2)
})

test('al cerrar la sesión sale el último estado, sin repetirlo', async ($, on) => {
  const w = world(on, 'canal-de-prueba')
  on('session.end', () => ({ sessionId: 's' }))
  await $.turn.start({ text: 'x', turnId: 't1' })
  await $.tool.call({ tool: PLAN, items: items('completed', 'in_progress') } as any)
  await w.clock.advance(5_000)
  await $.session.end({ reason: 'other' } as any)
  expect(w.sent).toHaveLength(2)
  expect(w.last()).toMatchObject({ estado: 'espera', hechas: 1, total: 2 })
})

test('una sesión sin actividad no envía nada al cerrarse', async ($, on) => {
  const w = world(on, 'canal-de-prueba')
  on('session.end', () => ({ sessionId: 's' }))
  await $.session.end({ reason: 'other' } as any)
  expect(w.sent).toHaveLength(0)
})
