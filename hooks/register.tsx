import { atom, read, update } from 'claude-code'
import type { CommandRunResult, Register } from 'claude-code'

import type { Idea, IdeaSession, IdeaStatus, Project, Thumbnail } from '../types'

const PLUGIN = 'narsil-idea'
const PANE = 'narsil-idea'
const DIR = 'docs/project'
const DATA = `${DIR}/project.json`
const DOC = `${DIR}/PROJECT.md`
const SVG_LIMIT = 131_072
const CLOSE_WORDS = new Set(['cerrar', 'close'])
const FORCE_WORDS = new Set(['forzar', 'force'])
// Anduril's to-do list ("Pendientes"): a task's project groups it, and a new name starts a new project.
const ANDURIL_TASK = 'mcp__anduril__save_task'
const IMAGE_WORDS = new Set(['imagen', 'image'])
const IMAGE_FILE = /\.(png|jpe?g|webp)$/i
const STATUS_MARK: Record<IdeaStatus, string> = { open: '○', chosen: '✓', discarded: '✗' }

// Change the tag when IdeaSession's fields change: it declines what an earlier
// version stored, which outlives a reload.
const session = atom(
  { plugin: 'narsil-idea', key: 'session' } as const,
  { isActive: false, project: null, thumbnail: null } as IdeaSession,
  { shape: 'session-1' },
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
  platform: () => Promise<string | undefined>
  run: (argv: readonly string[]) => Promise<{ exitCode: number; stdout: string }>
  pluginRoot: string
  state: () => Promise<IdeaSession>
  setState: (change: (state: IdeaSession) => IdeaSession) => Promise<void>
  registerTool: (tool: IdeaTool) => Promise<() => Promise<void>>
  openPane: (title: string) => Promise<void>
  closePane: () => Promise<void>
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

// Copies `from` to the project's `file` first when given, then returns a small
// JPEG of `file` for the pane. The copy fails loudly; a thumbnail never does.
async function makeThumbnail(io: Io, file: string, from = ''): Promise<Thumbnail | null> {
  const target = `${await io.root()}/${file}`
  if ((await io.platform()) !== 'windows') {
    if (from && (await io.run(['cp', from, target])).exitCode !== 0) throw new Error(`could not copy ${from}`)
    return null
  }
  const script = `${io.pluginRoot}/hooks/thumbnail.ps1`
  const argv = from
    ? ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', from, '-CopyTo', target]
    : ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', target]
  const ran = await io.run(argv)
  if (ran.exitCode !== 0) {
    if (from && !(await io.exists(file))) throw new Error(`could not copy ${from}`)
    return null
  }
  const [width, height, base64] = ran.stdout.trim().split(' ')
  const thumbnail = { width: Number(width), height: Number(height), base64: base64 ?? '' }
  return thumbnail.base64 && thumbnailSvg(thumbnail).length <= SVG_LIMIT ? thumbnail : null
}

function thumbnailSvg({ width, height, base64 }: Thumbnail): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    `<image href="data:image/jpeg;base64,${base64}" width="${width}" height="${height}"/></svg>`
}

// Each thumbnail write takes a ticket; a slow refresh whose ticket is no longer
// the latest finds a newer image already shown and drops its own.
let thumbnailTicket = 0

async function setThumbnail(io: Io, ticket: number, thumbnail: Thumbnail | null): Promise<void> {
  if (ticket !== thumbnailTicket) return
  await io.setState(state => ({ ...state, thumbnail }))
}

// Runs beside the queue, not in it: building the preview can take seconds and
// changes nothing but the preview.
async function refreshThumbnail(io: Io, project: Project): Promise<void> {
  const ticket = ++thumbnailTicket
  const thumbnail = project.concept ? await makeThumbnail(io, project.concept.file).catch(() => null) : null
  await setThumbnail(io, ticket, thumbnail)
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
    description: 'Copy a generated concept image (png, jpg or webp, usually just downloaded from Gemini) into the project and show it in the panel.',
    inputSchema: { type: 'object', properties: { path: STRING, prompt: STRING }, required: ['path', 'prompt'] },
    run: async (io, project, input) => {
      const path = text(input.path)
      if (!IMAGE_FILE.test(path)) throw new Error('the image must be a png, jpg or webp file')
      if (!(await io.exists(path))) throw new Error(`no file at ${path}`)
      const file = `${DIR}/concept.${extension(path)}`
      const ticket = ++thumbnailTicket
      const thumbnail = await makeThumbnail(io, file, path)
      const saved = await saveProject(io, { ...project, concept: { file, prompt: text(input.prompt) } })
      await setThumbnail(io, ticket, thumbnail)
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
  description: 'narsil-idea: Turn the project facilitator mode on or off for this folder. Call it when the person asks in their own words to start, open, resume or ideate a project (for example "abre el modo idea para Estantería", "quiero idear un proyecto", "retoma el proyecto"), or to leave or close that mode. action "open" with the project name to start one (omit name to resume the one saved here); action "close" to leave: it refuses while the plan or next steps are missing, and sends the open and chosen ideas to Anduril as tasks of the project. force: true closes anyway, only when the person insists.',
  inputSchema: {
    type: 'object',
    properties: { action: { type: 'string', enum: ['open', 'close'] }, name: { type: 'string' }, force: { type: 'boolean' } },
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
    `- To leave the mode call project_mode with action "close". It refuses while the plan or next steps are missing; pass force: true only when the person insists on leaving without them. Closing sends the open and chosen ideas to Anduril as tasks of the project "${project.name}".`,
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
  await io.openPane(project.name)
  void refreshThumbnail(io, project)
  void io.submit(existing
    ? `Narsil Idea: resume facilitating the project "${project.name}".`
    : `Narsil Idea: start facilitating the new project "${project.name}".`)
  return { text: `${existing ? 'Resumed' : 'Started'} "${project.name}" in ${DIR}/.` }
}

async function requestImage(io: Io): Promise<CommandRunResult> {
  const state = await io.state()
  if (!state.isActive || !state.project) return { text: 'Run /idea <project name> first.' }
  void io.submit(`Narsil Idea (/idea imagen): generate the concept image for "${state.project.name}" in Gemini and download it, then save it with save_concept_image.`)
  return { text: 'Asking Claude for the concept image.' }
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

// Sends each open or chosen idea not sent before as an Anduril task of the
// project. Anduril is optional: without it the ideas wait for the next close.
async function sendIdeasToAnduril(io: Io, project: Project): Promise<string> {
  const sent = new Set(project.sentToAnduril ?? [])
  const pending = project.ideas.filter(entry => entry.status !== 'discarded' && !sent.has(entry.id))
  if (pending.length === 0) return ''
  let failure = ''
  for (const entry of pending) {
    try {
      const done = await io.callTool({
        tool: ANDURIL_TASK,
        name: entry.text,
        project: project.name,
        description: `${entry.status === 'chosen' ? 'Chosen' : 'Open'} idea from the project "${project.name}" (narsil-idea).`,
      })
      if (done.deny) failure = done.deny
      else sent.add(entry.id)
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    if (failure) break
  }
  const count = sent.size - (project.sentToAnduril ?? []).length
  if (count > 0) await saveProject(io, { ...project, sentToAnduril: [...sent] })
  const lines = count > 0 ? [`Sent ${plural(count, 'idea')} to Anduril as tasks of the project "${project.name}".`] : []
  if (failure) lines.push(`Anduril did not take ${count > 0 ? 'the rest of the ideas' : 'the ideas'} (${failure}); closing again sends them.`)
  return lines.join('\n')
}

type Closing = { isClosed: boolean; text: string; missing: string[] }

async function closeProject(io: Io, force: boolean): Promise<Closing> {
  const project = (await io.state()).project ?? (await loadProject(io))
  const missing = project ? missingToClose(project) : []
  if (project && missing.length > 0 && !force) return { isClosed: false, text: '', missing }
  const sent = project ? await sendIdeasToAnduril(io, project) : ''
  await io.setState(state => ({ ...state, isActive: false }))
  await disposeTools()
  await io.closePane()
  return { isClosed: true, text: ['Facilitator mode closed. The record stays in docs/project/.', sent].filter(Boolean).join('\n'), missing }
}

function fileUrl(root: string, file: string): string {
  const path = `${root}/${file}`.replace(/\\/g, '/')
  return `file:///${path.replace(/^\/+/, '')}`
}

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
      void $.ui.open({ id: PANE, title: state.project.name })
    }
    return next(e)
  })

  on('command.run', { command: 'idea' }, async ($, e) => {
    const io: Io = {
      exists: path => $.fs.exists(path),
      readText: path => $.fs.read(path),
      writeText: (path, data) => $.fs.write(path, data),
      root: () => $.session.root(),
      platform: async () => (await $.session.info()).platform,
      run: argv => $.process.run(argv, { timeoutMs: 30_000 }),
      pluginRoot: $.plugin.root,
      state: () => read($, session),
      setState: async change => { await update($, session, change) },
      registerTool: async tool => disposer(await $.tool.register({
        name: tool.name,
        description: `narsil-idea: ${tool.description}`,
        inputSchema: tool.inputSchema,
        isDeferred: false,
        ...(tool.isReadOnly ? { isReadOnly: true as const } : {}),
      })),
      openPane: async title => { await $.ui.open({ id: PANE, title }) },
      closePane: () => $.ui.close({ id: PANE }),
      // A command.run hook holds the turn a submit would wait on: send it once the hook has returned.
      submit: async text => { $.clock.after(50, () => { void $.prompt.submit({ text }) }) },
      callTool: async input => await $.tool.call(input as never),
    }
    const args = e.args.trim()
    const [word = '', option = ''] = args.toLowerCase().split(/\s+/)
    return serialized(async () => {
      if (CLOSE_WORDS.has(word)) {
        const closing = await closeProject(io, FORCE_WORDS.has(option))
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
      platform: async () => (await $.session.info()).platform,
      run: argv => $.process.run(argv, { timeoutMs: 30_000 }),
      pluginRoot: $.plugin.root,
      state: () => read($, session),
      setState: async change => { await update($, session, change) },
      registerTool: async tool => disposer(await $.tool.register({
        name: tool.name,
        description: `narsil-idea: ${tool.description}`,
        inputSchema: tool.inputSchema,
        isDeferred: false,
        ...(tool.isReadOnly ? { isReadOnly: true as const } : {}),
      })),
      openPane: async title => { await $.ui.open({ id: PANE, title }) },
      closePane: () => $.ui.close({ id: PANE }),
      // The model is already in its turn: it goes on from the tool's result.
      submit: async () => undefined,
      callTool: async input => await $.tool.call(input as never),
    }
    const input = e as unknown as Record<string, unknown>
    try {
      return await serialized(async () => {
        if (text(input.action) === 'close') {
          const closing = await closeProject(io, input.force === true)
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
        platform: async () => (await $.session.info()).platform,
        run: argv => $.process.run(argv, { timeoutMs: 30_000 }),
        pluginRoot: $.plugin.root,
        state: () => read($, session),
        setState: async change => { await update($, session, change) },
        registerTool: async () => { throw new Error('tools register from /idea') },
        openPane: async () => undefined,
        closePane: async () => undefined,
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

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const elements = $.ui.resolve(e)
    const { Box, Text, Markdown } = elements
    const Svg = 'Svg' in elements ? elements.Svg : undefined
    const state = await read($, session)
    const project = state.project
    if (!project) return <Text dimColor>Run /idea {'<project name>'} to start a project.</Text>
    const concept = project.concept
    const root = concept ? await $.session.root() : ''
    return (
      <Box flexDirection="column" gap={1}>
        <Markdown text={projectMarkdown(project, false)} />
        {concept && Svg && state.thumbnail && (
          <Svg source={thumbnailSvg(state.thumbnail)} alt={`Concept image: ${concept.prompt}`} width={Math.min(state.thumbnail.width, 360)} />
        )}
        {concept && <Markdown text={`[Open concept image](${fileUrl(root, concept.file)})`} />}
        {!state.isActive && <Text dimColor>Facilitator mode is off. Run /idea to resume.</Text>}
      </Box>
    )
  })
}
