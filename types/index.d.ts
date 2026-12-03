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
  /** Ids of the ideas already sent to Anduril as tasks, so closing again never repeats them. */
  sentToAnduril?: string[]
}

export type Thumbnail = { width: number; height: number; base64: string }

export type IdeaSession = {
  isActive: boolean
  project: Project | null
  thumbnail: Thumbnail | null
}

declare module 'claude-code' {
  interface PluginState {
    'narsil-idea': { session: Shaped<IdeaSession> }
  }
}
