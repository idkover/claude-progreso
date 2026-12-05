export type Planned = {
  title: string
  model?: string
  effort?: string
  after?: string
}

export type Flow = {
  title: string
  phase: string
  done: number
  total: number
  planned: Planned[]
}

export type AgentStatusRow = 'running' | 'done' | 'failed' | 'stopped'

export type AgentRow = {
  id: string
  description: string
  type: string
  model: string
  effort?: string
  status: AgentStatusRow
  startedAt: number
  endedAt?: number
  stepDone: number
  stepTotal: number
  stepNote: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
}

export type PlanItem = {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export type BgKind = 'shell' | 'monitor' | 'workflow' | 'other'

export type BgTask = {
  id: string
  kind: BgKind
  description: string
  status: 'running' | 'done' | 'stopped'
  startedAt: number
  endedAt?: number
}

export type MainUsage = {
  model: string
  effort?: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  activeMs: number
  turnStartedAt?: number
  lastEndedAt?: number
}

export type Ultra = {
  isOn: boolean
  since: number
}

declare module 'claude-code' {
  interface PluginState {
    progreso: {
      ultra: Shaped<Ultra>
      main: Shaped<MainUsage>
      plan: Shaped<PlanItem[]>
      bg: Shaped<BgTask[]>
      flow: Shaped<Flow | null>
      agents: Shaped<AgentRow[]>
      isBandHidden: boolean
      isFinishedCollapsed: boolean
    }
  }
}
