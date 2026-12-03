export type IdeaStatus = 'open' | 'chosen' | 'discarded'

export type Idea = { id: string; text: string; status: IdeaStatus }

export type Brief = {
  problem: string
  goal: string
  audience: string
  constraints: string[]
}

export type AttachedFile = { path: string; note: string }

export type ConceptImage = { file: string; prompt: string }

export type Project = {
  version: 1
  name: string
  createdAt: string
  updatedAt: string
  brief: Brief | null
  plan: string[]
  ideas: Idea[]
  nextSteps: string[]
  files: AttachedFile[]
  concept: ConceptImage | null
  /** What closing already sent to Anduril (an idea by its id, a step as next:<text> or plan:<text>), so it never sends it twice. */
  sentToAnduril?: string[]
}

export type IdeaSession = {
  isActive: boolean
  project: Project | null
}

declare module 'claude-code' {
  interface PluginState {
    'narsil-idea': { session: Shaped<IdeaSession> }
  }
}
