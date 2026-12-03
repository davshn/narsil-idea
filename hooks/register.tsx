import { atom, read, update } from 'claude-code'
import type { CommandRunResult, Register } from 'claude-code'

import type { Idea, IdeaSession, IdeaStatus, Project } from '../types'

const PLUGIN = 'narsil-idea'
const DIR = 'docs/project'
const DATA = `${DIR}/project.json`
const DOC = `${DIR}/PROJECT.md`
const CLOSE_WORDS = new Set(['cerrar', 'close'])
const FORCE_WORDS = new Set(['forzar', 'force'])
// After /idea cerrar: close without sending anything to Anduril (a test project, say).
const QUIET = /\b(sin enviar|no enviar|no send)\b/
// Anduril's to-do list ("Pendientes"): a task's project groups it, and a new name starts a new project.
const ANDURIL_TASK = 'mcp__anduril__save_task'
const IMAGE_WORDS = new Set(['imagen', 'image'])
const IMAGE_FILE = /\.(png|jpe?g|webp)$/i
const STATUS_MARK: Record<IdeaStatus, string> = { open: '○', chosen: '✓', discarded: '✗' }

// Change the tag when IdeaSession's fields change: it declines what an earlier
// version stored, which outlives a reload.
const session = atom(
  { plugin: 'narsil-idea', key: 'session' } as const,
  { isActive: false, project: null } as IdeaSession,
  { shape: 'session-2' },
)

const now = () => new Date().toISOString()
const newId = () => Math.random().toString(36).slice(2, 8)
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const texts = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : [])
const extension = (path: string) => (path.match(IMAGE_FILE)?.[1] ?? 'png').toLowerCase().replace('jpeg', 'jpg')

function emptyProject(name: string): Project {
  const at = now()
  return { version: 1, name, createdAt: at, updatedAt: at, brief: null, plan: [], ideas: [], nextSteps: [], files: [], concept: null }
}

function list(items: readonly string[], empty: string, numbered = false): string {
  if (items.length === 0) return `_${empty}_`
  return items.map((item, index) => `${numbered ? `${index + 1}.` : '-'} ${item}`).join('\n')
}

function ideaLine(idea: Idea): string {
  const body = idea.status === 'discarded' ? `~~${idea.text}~~` : idea.text
  return `- ${STATUS_MARK[idea.status]} ${body} \`${idea.id}\``
}

export function projectMarkdown(project: Project, withImage: boolean): string {
  const lines = [`# ${project.name}`, '', `_Updated ${project.updatedAt.slice(0, 16).replace('T', ' ')} UTC_`, '', '## Brief']
  const brief = project.brief
  if (brief) {
    lines.push(`**Problem:** ${brief.problem}`, '', `**Goal:** ${brief.goal}`)
    if (brief.audience) lines.push('', `**Audience:** ${brief.audience}`)
    if (brief.constraints.length > 0) lines.push('', '**Constraints:**', list(brief.constraints, ''))
  } else {
    lines.push('_No brief yet._')
  }
  lines.push('', '## Ideas', project.ideas.length > 0 ? project.ideas.map(ideaLine).join('\n') : '_No ideas yet._')
  lines.push('', '## Plan', list(project.plan, 'No plan yet.', true))
  lines.push('', '## Next steps', list(project.nextSteps, 'No next steps yet.'))
  const files = project.files.map(file => `\`${file.path}\`${file.note ? ` — ${file.note}` : ''}`)
  lines.push('', '## Files', list(files, 'No files attached.'))
  if (withImage && project.concept) {
    lines.push('', '## Concept image', `![Concept](${project.concept.file.split('/').pop()})`, '', `Prompt: ${project.concept.prompt}`)
  }
  return lines.join('\n') + '\n'
}

// The engine reads every `$` call off the source, so `$` is never handed to a
// helper: each hook builds this table of closures that spell the calls in place.
type Io = {
  exists: (path: string) => Promise<boolean>
  readText: (path: string) => Promise<string>
  writeText: (path: string, data: string) => Promise<void>
  root: () => Promise<string>
  run: (argv: readonly string[]) => Promise<{ exitCode: number; stdout: string }>
  state: () => Promise<IdeaSession>
  setState: (change: (state: IdeaSession) => IdeaSession) => Promise<void>
  registerTool: (tool: IdeaTool) => Promise<() => Promise<void>>
  startDashboard: () => Promise<Dashboard>
  openBrowser: (url: string) => Promise<void>
  submit: (text: string) => Promise<void>
  callTool: (input: Record<string, unknown>) => Promise<{ deny?: string }>
}

async function loadProject(io: Io): Promise<Project | null> {
  if (!(await io.exists(DATA))) return null
  const parsed = JSON.parse(await io.readText(DATA)) as Project
  return parsed.version === 1 ? parsed : null
}

async function saveProject(io: Io, project: Project): Promise<Project> {
  // Each hook builds its own io (`$` cannot leave the hook), so a new write path
  // is easy to add outside the queue: this makes the tests catch it.
  if (!isQueued) throw new Error('project record writes must run through serialized()')
  const saved: Project = { ...project, updatedAt: now() }
  await io.writeText(DATA, JSON.stringify(saved, null, 2) + '\n')
  await io.writeText(DOC, projectMarkdown(saved, true))
  await io.setState(state => ({ ...state, project: saved }))
  return saved
}

// `$.fs` writes text only, so the image is copied by Node, which the dashboard needs anyway.
async function copyImage(io: Io, from: string, file: string): Promise<void> {
  const target = `${await io.root()}/${file}`
  const ran = await io.run(['node', '-e', 'require("fs").copyFileSync(process.argv[1], process.argv[2])', from, target])
  if (ran.exitCode !== 0) throw new Error(`could not copy ${from}`)
}

// The dashboard: a Node server (dashboard/server.mjs) that serves this folder's
// record to the browser and tells the page when it changes. It lives as long as
// the mode is on, or until the module reloads; a page left open reconnects on its own.
type Dashboard = { url: string; stop: () => void }
let dashboard: Dashboard | null = null

// The same folder asks for the same port, so a page left open finds the server
// again after a reload; a busy port makes the server take another.
function portFor(root: string): number {
  let hash = 0
  for (const char of root.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return 41_000 + (hash % 1000)
}

type ServerPiece = { stream: string; text: string }
type ServerStream = AsyncIterable<ServerPiece> & { return?: () => unknown }

// Resolves once the server prints its port; keeps reading its output for its life.
function watchServer(child: ServerStream): Promise<Dashboard> {
  return new Promise((resolve, reject) => {
    let started: Dashboard | null = null
    let errors = ''
    void (async () => {
      try {
        for await (const piece of child) {
          if (piece.stream === 'stderr') errors = (errors + piece.text).slice(-400)
          const port: string | undefined = started ? undefined : piece.text.match(/listening (\d+)/)?.[1]
          if (port) {
            started = { url: `http://127.0.0.1:${port}/`, stop: () => void child.return?.() }
            resolve(started)
          }
        }
        if (!started) reject(new Error(errors.trim() || 'the dashboard server stopped before it started'))
      } catch (error) {
        if (!started) reject(error)
      }
      if (started && dashboard === started) dashboard = null
    })()
  })
}

async function showDashboard(io: Io, open: boolean): Promise<string> {
  dashboard ??= await io.startDashboard()
  if (open) await io.openBrowser(dashboard.url)
  return dashboard.url
}

function stopDashboard(): void {
  dashboard?.stop()
  dashboard = null
}

type ToolDone = { project: Project; message: string }

type IdeaTool = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  isReadOnly?: true
  run: (io: Io, project: Project, input: Record<string, unknown>) => Promise<ToolDone>
}

const STRING = { type: 'string' }
const STRINGS = { type: 'array', items: STRING }

const TOOLS: readonly IdeaTool[] = [
  {
    name: 'save_brief',
    description: 'Replace the project brief. Summarise it to the person and get their agreement first.',
    inputSchema: {
      type: 'object',
      properties: { problem: STRING, goal: STRING, audience: STRING, constraints: STRINGS },
      required: ['problem', 'goal'],
    },
    run: async (io, project, input) => {
      const brief = { problem: text(input.problem), goal: text(input.goal), audience: text(input.audience), constraints: texts(input.constraints) }
      if (!brief.problem || !brief.goal) throw new Error('problem and goal are required')
      return { project: await saveProject(io, { ...project, brief }), message: 'Brief saved.' }
    },
  },
  {
    name: 'save_plan',
    description: 'Replace the project plan with ordered steps. Summarise it to the person and get their agreement first.',
    inputSchema: { type: 'object', properties: { steps: STRINGS }, required: ['steps'] },
    run: async (io, project, input) => {
      const plan = texts(input.steps)
      return { project: await saveProject(io, { ...project, plan }), message: `Plan saved with ${plan.length} steps.` }
    },
  },
  {
    name: 'add_idea',
    description: 'Record one idea, yours or the person\'s, as open. Returns its id.',
    inputSchema: { type: 'object', properties: { text: STRING }, required: ['text'] },
    run: async (io, project, input) => {
      const idea: Idea = { id: newId(), text: text(input.text), status: 'open' }
      if (!idea.text) throw new Error('text is required')
      return { project: await saveProject(io, { ...project, ideas: [...project.ideas, idea] }), message: `Idea ${idea.id} added.` }
    },
  },
  {
    name: 'set_idea_status',
    description: 'Mark an idea as chosen, discarded or open again, by the id add_idea returned.',
    inputSchema: {
      type: 'object',
      properties: { id: STRING, status: { type: 'string', enum: ['open', 'chosen', 'discarded'] } },
      required: ['id', 'status'],
    },
    run: async (io, project, input) => {
      const id = text(input.id)
      const status = text(input.status) as IdeaStatus
      if (!(status in STATUS_MARK)) throw new Error('status must be open, chosen or discarded')
      if (!project.ideas.some(idea => idea.id === id)) throw new Error(`no idea has the id ${id}`)
      const ideas = project.ideas.map(idea => (idea.id === id ? { ...idea, status } : idea))
      return { project: await saveProject(io, { ...project, ideas }), message: `Idea ${id} is ${status}.` }
    },
  },
  {
    name: 'set_next_steps',
    description: 'Replace the list of next steps.',
    inputSchema: { type: 'object', properties: { steps: STRINGS }, required: ['steps'] },
    run: async (io, project, input) => {
      const nextSteps = texts(input.steps)
      return { project: await saveProject(io, { ...project, nextSteps }), message: `${nextSteps.length} next steps saved.` }
    },
  },
  {
    name: 'attach_file',
    description: 'Reference an existing file (sketch, document, photo) in the project record, with a short note on why it matters.',
    inputSchema: { type: 'object', properties: { path: STRING, note: STRING }, required: ['path'] },
    run: async (io, project, input) => {
      const path = text(input.path)
      if (!(await io.exists(path))) throw new Error(`no file at ${path}`)
      const files = [...project.files.filter(file => file.path !== path), { path, note: text(input.note) }]
      return { project: await saveProject(io, { ...project, files }), message: `Attached ${path}.` }
    },
  },
  {
    name: 'save_concept_image',
    description: 'Copy a generated concept image (png, jpg or webp, usually just downloaded from Gemini) into the project and show it at the center of the dashboard.',
    inputSchema: { type: 'object', properties: { path: STRING, prompt: STRING }, required: ['path', 'prompt'] },
    run: async (io, project, input) => {
      const path = text(input.path)
      if (!IMAGE_FILE.test(path)) throw new Error('the image must be a png, jpg or webp file')
      if (!(await io.exists(path))) throw new Error(`no file at ${path}`)
      const file = `${DIR}/concept.${extension(path)}`
      await copyImage(io, path, file)
      const saved = await saveProject(io, { ...project, concept: { file, prompt: text(input.prompt) } })
      return { project: saved, message: `Concept image saved as ${file}.` }
    },
  },
  {
    name: 'get_project',
    description: 'Read the whole project record: brief, ideas with their ids, plan, next steps, files and concept image.',
    inputSchema: { type: 'object' },
    isReadOnly: true,
    run: async (_, project) => ({ project, message: projectMarkdown(project, true) }),
  },
]

const toolName = (name: string) => `mcp__${PLUGIN}__${name}`

// Always listed, so a request in plain words (typed or dictated) can turn the
// mode on or off without the slash command.
const MODE_TOOL = {
  name: 'project_mode',
  description: 'narsil-idea: Turn the project facilitator mode on or off for this folder. Call it when the person asks in their own words to start, open, resume or ideate a project (for example "abre el modo idea para Estantería", "quiero idear un proyecto", "retoma el proyecto"), or to leave or close that mode. action "open" with the project name to start one (omit name to resume the one saved here); action "close" to leave: it refuses while the plan or next steps are missing, and sends the next steps, the plan steps and the open and chosen ideas to Anduril as tasks of the project. force: true closes anyway, only when the person insists. sendToAnduril: false closes without sending anything, only when the person asks not to send (for example a test project); a later close sends it.',
  inputSchema: {
    type: 'object',
    properties: { action: { type: 'string', enum: ['open', 'close'] }, name: { type: 'string' }, force: { type: 'boolean' }, sendToAnduril: { type: 'boolean' } },
    required: ['action'],
  },
}
let registered: Array<() => Promise<void>> = []

// Every change reads the whole record, edits it and writes it back, so two
// calls at once would each write over the other. They take turns here instead.
let queue: Promise<unknown> = Promise.resolve()
let isQueued = false
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    isQueued = true
    try {
      return await work()
    } finally {
      isQueued = false
    }
  })
  queue = run.catch(() => undefined)
  return run
}

// Older engines answer a registration without dispose: the tool then stays
// listed until the session ends and answers from the saved record.
const disposer = (registration: object): (() => Promise<void>) =>
  (registration as { dispose?: () => Promise<void> }).dispose ?? (async () => undefined)

async function registerTools(io: Io): Promise<void> {
  if (registered.length > 0) return
  for (const tool of TOOLS) registered.push(await io.registerTool(tool))
}

async function disposeTools(): Promise<void> {
  const disposing = registered
  registered = []
  await Promise.all(disposing.map(dispose => dispose().catch(() => undefined)))
}

const missingToClose = (project: Project): string[] => [
  ...(project.plan.length === 0 ? ['a plan'] : []),
  ...(project.nextSteps.length === 0 ? ['next steps'] : []),
]

function facilitator(project: Project): string {
  const missing = missingToClose(project)
  return [
    'NARSIL IDEA: PROJECT FACILITATOR MODE',
    `The person is shaping the project "${project.name}" with you. Reply in the person's language.`,
    '- Be proactive: propose concrete ideas, alternatives and tradeoffs without waiting to be asked.',
    '- Ask exactly one question at a time, then stop and wait for the answer.',
    '- Before saving, say in one or two lines what you will save; save once the person agrees.',
    '- Work in stages and say when you move on: 1) the brief, 2) ideas, proposed and collected, then chosen or discarded with set_idea_status, 3) a plan of ordered steps built from the chosen ideas, 4) next steps: the few concrete actions that come right after this conversation.',
    '- The project is not finished until a plan and next steps are saved. When the person wants to stop before that, draft both from what is already agreed and ask to save them.',
    '- After each saved decision, check that the next steps still say what comes next, and update them with set_next_steps when they do not.',
    `- To leave the mode call project_mode with action "close". It refuses while the plan or next steps are missing; pass force: true only when the person insists on leaving without them. Closing sends the next steps, the plan steps and the open and chosen ideas to Anduril as tasks of the project "${project.name}", each once; pass sendToAnduril: false only when the person asks not to send them.`,
    missing.length > 0 ? `- Still missing before the project can close: ${missing.join(' and ')}.` : '- The plan and next steps are saved: the project can close.',
    '- Keep the record current only through the narsil-idea tools (save_brief, save_plan, add_idea, set_idea_status, set_next_steps, attach_file, save_concept_image, get_project). Never edit docs/project/ by hand.',
    '- Do not write product code in this mode unless the person explicitly asks for it.',
    '- When the brief is clear and there is no concept image, offer it once as a question that names both steps, for example "¿Genero y descargo la imagen conceptual?". A yes to that question is the person\'s request to generate and download it.',
    'Concept image recipe, only when the person asked for it (in their own words, a yes to your offer, or /idea imagen):',
    '1. Write a concise visual prompt from the brief: subject, materials, style, setting, no text in the image.',
    '2. With Claude in Chrome, open https://gemini.google.com/app in a new tab, type the prompt, send it and wait for the image.',
    '3. Press the image\'s "Download full size" button and find the newest image file in the Downloads folder.',
    '4. Call save_concept_image with that path and the prompt you used.',
    '',
    'Current project record:',
    projectMarkdown(project, false),
  ].join('\n')
}

async function openProject(io: Io, name: string): Promise<CommandRunResult> {
  const existing = await loadProject(io)
  if (existing && name && existing.name.toLowerCase() !== name.toLowerCase()) {
    return { text: `This folder already holds the project "${existing.name}". Run /idea to resume it.` }
  }
  if (!existing && !name) {
    return { text: 'Run /idea <project name> to start a project, /idea to resume it, /idea imagen for the concept image, /idea cerrar to leave.' }
  }
  const project = existing ?? (await saveProject(io, emptyProject(name)))
  await io.setState(state => ({ ...state, isActive: true, project }))
  await registerTools(io)
  // The record is saved and the mode is on either way: a dashboard that cannot start is only reported.
  const shown = await showDashboard(io, true).then(
    url => `Dashboard: ${url}`,
    error => `The dashboard did not open (${error instanceof Error ? error.message : String(error)}); the record is in ${DOC}.`,
  )
  void io.submit(existing
    ? `Narsil Idea: resume facilitating the project "${project.name}".`
    : `Narsil Idea: start facilitating the new project "${project.name}".`)
  return { text: `${existing ? 'Resumed' : 'Started'} "${project.name}" in ${DIR}/.\n${shown}` }
}

async function requestImage(io: Io): Promise<CommandRunResult> {
  const state = await io.state()
  if (!state.isActive || !state.project) return { text: 'Run /idea <project name> first.' }
  void io.submit(`Narsil Idea (/idea imagen): generate the concept image for "${state.project.name}" in Gemini and download it, then save it with save_concept_image.`)
  return { text: 'Asking Claude for the concept image.' }
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

type TaskKind = 'next step' | 'plan step' | 'idea'
type OutgoingTask = { key: string; kind: TaskKind; name: string; description: string }

// What closing hands to Anduril, most actionable first: the next steps, the plan
// in order, then the open and chosen ideas. Each has a key in sentToAnduril
// (an idea by its id, a step by its text), so closing again sends only what is new.
function tasksFor(project: Project): OutgoingTask[] {
  const of = `of the project "${project.name}" (narsil-idea).`
  return [
    ...project.nextSteps.map(step => ({ key: `next:${step}`, kind: 'next step' as const, name: step, description: `Next step ${of}` })),
    ...project.plan.map((step, index) => ({
      key: `plan:${step}`,
      kind: 'plan step' as const,
      name: step,
      description: `Plan step ${index + 1} of ${project.plan.length} ${of}`,
    })),
    ...project.ideas
      .filter(entry => entry.status !== 'discarded')
      .map(entry => ({ key: entry.id, kind: 'idea' as const, name: entry.text, description: `Idea (${entry.status}) from the project "${project.name}" (narsil-idea).` })),
  ]
}

function listing(parts: string[]): string {
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts.join('')
}

// Sends each task not sent before to Anduril under the project's name.
// Anduril is optional: without it the tasks wait for the next close.
async function sendToAnduril(io: Io, project: Project): Promise<string> {
  const sent = new Set(project.sentToAnduril ?? [])
  const pending = tasksFor(project).filter(task => !sent.has(task.key))
  if (pending.length === 0) return ''
  const counts: Record<TaskKind, number> = { 'next step': 0, 'plan step': 0, idea: 0 }
  let failure = ''
  for (const task of pending) {
    try {
      const done = await io.callTool({ tool: ANDURIL_TASK, name: task.name, project: project.name, description: task.description })
      if (done.deny) failure = done.deny
      else {
        sent.add(task.key)
        counts[task.kind]++
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    if (failure) break
  }
  const count = counts['next step'] + counts['plan step'] + counts.idea
  if (count > 0) await saveProject(io, { ...project, sentToAnduril: [...sent] })
  const parts = (Object.keys(counts) as TaskKind[]).filter(kind => counts[kind] > 0).map(kind => plural(counts[kind], kind))
  const lines = count > 0 ? [`Sent ${plural(count, 'task')} to Anduril under the project "${project.name}": ${listing(parts)}.`] : []
  if (failure) lines.push(`Anduril did not take ${count > 0 ? 'the rest of the tasks' : 'the tasks'} (${failure}); closing again sends them.`)
  return lines.join('\n')
}

type Closing = { isClosed: boolean; text: string; missing: string[] }

async function closeProject(io: Io, force: boolean, send = true): Promise<Closing> {
  const project = (await io.state()).project ?? (await loadProject(io))
  const missing = project ? missingToClose(project) : []
  if (project && missing.length > 0 && !force) return { isClosed: false, text: '', missing }
  const sent = !project ? '' : send ? await sendToAnduril(io, project) : 'Nothing was sent to Anduril, as asked; a later close sends it.'
  await io.setState(state => ({ ...state, isActive: false }))
  await disposeTools()
  stopDashboard()
  return { isClosed: true, text: ['Facilitator mode closed. The record stays in docs/project/.', sent].filter(Boolean).join('\n'), missing }
}

// The person's default browser, without a shell: the URL is never parsed as a command.
function browserCommand(platform: string | undefined, url: string): string[] {
  if (platform === 'windows') return ['rundll32', 'url.dll,FileProtocolHandler', url]
  if (platform === 'macos') return ['open', url]
  if (platform === 'wsl') return ['explorer.exe', url]
  return ['xdg-open', url]
}

const serverArgv = (pluginRoot: string, root: string) => ['node', `${pluginRoot}/dashboard/server.mjs`, root, String(portFor(root))]

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'idea',
      description: 'Shape a project with a proactive facilitator',
      argumentHint: '[project name | imagen | cerrar]',
    })
    await $.tool.register({ ...MODE_TOOL, isDeferred: false })
    const state = await read($, session)
    if (state.isActive && state.project) {
      if (registered.length === 0) {
        for (const tool of TOOLS) {
          const registration = await $.tool.register({
            name: tool.name,
            description: `narsil-idea: ${tool.description}`,
            inputSchema: tool.inputSchema,
            isDeferred: false,
            ...(tool.isReadOnly ? { isReadOnly: true as const } : {}),
          })
          registered.push(disposer(registration))
        }
      }
      // A reload stops the server with the module: start it again on the same port,
      // where a page left open reconnects. The browser opens only from /idea.
      if (!dashboard) {
        const root = await $.session.root()
        void watchServer($.process.spawn({ argv: serverArgv($.plugin.root, root) }) as never)
          .then(started => { dashboard ??= started }, () => undefined)
      }
    }
    return next(e)
  })

  on('command.run', { command: 'idea' }, async ($, e) => {
    const io: Io = {
      exists: path => $.fs.exists(path),
      readText: path => $.fs.read(path),
      writeText: (path, data) => $.fs.write(path, data),
      root: () => $.session.root(),
      run: argv => $.process.run(argv, { timeoutMs: 30_000 }),
      state: () => read($, session),
      setState: async change => { await update($, session, change) },
      registerTool: async tool => disposer(await $.tool.register({
        name: tool.name,
        description: `narsil-idea: ${tool.description}`,
        inputSchema: tool.inputSchema,
        isDeferred: false,
        ...(tool.isReadOnly ? { isReadOnly: true as const } : {}),
      })),
      startDashboard: async () => watchServer($.process.spawn({ argv: serverArgv($.plugin.root, await $.session.root()) }) as never),
      openBrowser: async url => { await $.process.run(browserCommand((await $.session.info()).platform, url), { timeoutMs: 10_000 }) },
      // A command.run hook holds the turn a submit would wait on: send it once the hook has returned.
      submit: async text => { $.clock.after(50, () => { void $.prompt.submit({ text }) }) },
      callTool: async input => await $.tool.call(input as never),
    }
    const args = e.args.trim()
    const [word = '', ...options] = args.toLowerCase().split(/\s+/)
    return serialized(async () => {
      if (CLOSE_WORDS.has(word)) {
        const closing = await closeProject(io, options.some(option => FORCE_WORDS.has(option)), !QUIET.test(options.join(' ')))
        if (closing.isClosed) return { text: closing.text }
        const name = (await io.state()).project?.name ?? ''
        void io.submit(`Narsil Idea (/idea cerrar): the person wants to close "${name}", which still needs ${closing.missing.join(' and ')}. Draft them from what is agreed, ask to save them, then close with project_mode.`)
        return { text: `"${name}" still needs ${closing.missing.join(' and ')}: asking Claude to finish them. /idea cerrar forzar closes anyway.` }
      }
      if (IMAGE_WORDS.has(word)) return requestImage(io)
      return openProject(io, args)
    })
  })

  on('tool.run', { tool: 'mcp__narsil-idea__project_mode' as never }, async ($, e) => {
    const io: Io = {
      exists: path => $.fs.exists(path),
      readText: path => $.fs.read(path),
      writeText: (path, data) => $.fs.write(path, data),
      root: () => $.session.root(),
      run: argv => $.process.run(argv, { timeoutMs: 30_000 }),
      state: () => read($, session),
      setState: async change => { await update($, session, change) },
      registerTool: async tool => disposer(await $.tool.register({
        name: tool.name,
        description: `narsil-idea: ${tool.description}`,
        inputSchema: tool.inputSchema,
        isDeferred: false,
        ...(tool.isReadOnly ? { isReadOnly: true as const } : {}),
      })),
      startDashboard: async () => watchServer($.process.spawn({ argv: serverArgv($.plugin.root, await $.session.root()) }) as never),
      openBrowser: async url => { await $.process.run(browserCommand((await $.session.info()).platform, url), { timeoutMs: 10_000 }) },
      // The model is already in its turn: it goes on from the tool's result.
      submit: async () => undefined,
      callTool: async input => await $.tool.call(input as never),
    }
    const input = e as unknown as Record<string, unknown>
    try {
      return await serialized(async () => {
        if (text(input.action) === 'close') {
          const closing = await closeProject(io, input.force === true, input.sendToAnduril !== false)
          return {
            result: closing.isClosed
              ? closing.text
              : `Not closed: the project still needs ${closing.missing.join(' and ')}. Draft them from what is agreed, ask the person to save them, then close again. Pass force: true only if the person insists on leaving without them.`,
          }
        }
        const done = await openProject(io, text(input.name))
        const state = await io.state()
        const message = state.isActive && state.project
          ? `${done.text}\nFacilitator mode is on from now on: greet briefly, say what is saved, and ask your first question.\n\n${facilitator(state.project)}`
          : done.text ?? ''
        return { result: message }
      })
    } catch (error) {
      return { deny: `narsil-idea: ${error instanceof Error ? error.message : String(error)}` }
    }
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const state = await read($, session)
    if (!state.isActive || !state.project) return composed
    return { sections: [...composed.sections, { id: `${PLUGIN}:facilitator`, text: facilitator(state.project), scope: 'session' as const }] }
  })

  for (const tool of TOOLS) {
    on('tool.run', { tool: toolName(tool.name) as never }, async ($, e) => {
      const io: Io = {
        exists: path => $.fs.exists(path),
        readText: path => $.fs.read(path),
        writeText: (path, data) => $.fs.write(path, data),
        root: () => $.session.root(),
        run: argv => $.process.run(argv, { timeoutMs: 30_000 }),
        state: () => read($, session),
        setState: async change => { await update($, session, change) },
        registerTool: async () => { throw new Error('tools register from /idea') },
        startDashboard: async () => { throw new Error('the dashboard starts from /idea') },
        openBrowser: async () => undefined,
        submit: async () => undefined,
        callTool: async () => { throw new Error('only closing calls other tools') },
      }
      return serialized(async () => {
        const state = await io.state()
        const project = state.project ?? (await loadProject(io))
        if (!project) return { deny: 'No narsil-idea project is open here. Start one with project_mode when the person asks for it.' }
        try {
          const done = await tool.run(io, project, e as unknown as Record<string, unknown>)
          return { result: done.message }
        } catch (error) {
          return { deny: `narsil-idea: ${error instanceof Error ? error.message : String(error)}` }
        }
      })
    })
  }
}
