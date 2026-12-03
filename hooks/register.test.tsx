import { expect, test } from 'claude-code/testing'

// The test runner has timers; the mod's types leave them out because the module itself has none.
declare const setTimeout: (run: () => void, ms: number) => unknown

const PANE = {
  plugin: 'narsil-idea',
  component: 'Pane',
  requestId: 'narsil-idea',
  props: {
    title: 'Desk Shelf',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

// The engine stamps origin and presentation on a typed command; a test leaves them out.
const idea = (args: string) => ({ command: 'idea', args }) as never

test('the pane asks for /idea before any project exists', async ($) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect((await ui.find({ type: 'Text' }))?.text).toBe('Run /idea <project name> to start a project.')
  await ui.unmount()
})

test('/idea <name> saves the record, opens the pane and starts facilitating', async ($, on) => {
  const files = new Map<string, string>()
  const submitted: string[] = []
  const tools: string[] = []
  const saved = (suffix: string) =>
    [...files].find(([path]) => path.replace(/\\/g, '/').endsWith(suffix))?.[1]
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'idea' } }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.root', () => ({ value: '/work' }))
  on('session.info', () => ({ value: { platform: 'linux' } as never }))
  on('tool.register', (_, e) => {
    tools.push(e.name)
    return { value: { tool: `mcp__narsil-idea__${e.name}` } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.after', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)
    return { text: e.text }
  })

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run(idea('Desk Shelf'))
  for (let tick = 0; tick < 20 && submitted.length === 0; tick++) await Promise.resolve()

  expect(ran.text).toBe('Started "Desk Shelf" in docs/project/.')
  expect(JSON.parse(saved('docs/project/project.json') ?? '{}').name).toBe('Desk Shelf')
  expect(saved('docs/project/PROJECT.md')?.startsWith('# Desk Shelf')).toBe(true)
  expect(tools).toContain('save_brief')
  expect(submitted[0]).toBe('Narsil Idea: start facilitating the new project "Desk Shelf".')

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const record = await ui.find({ type: 'Markdown' })
  expect(String(record?.props.text).includes('_No brief yet._')).toBe(true)
  await ui.unmount()

  expect(tools).toContain('project_mode')

  const again = await $.command.run(idea('Another name'))
  expect(again.text).toBe('This folder already holds the project "Desk Shelf". Run /idea to resume it.')
})

test('project_mode opens a project from a request in plain words', async ($, on) => {
  const files = new Map<string, string>()
  const opened: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'idea' } }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.root', () => ({ value: '/work' }))
  on('session.info', () => ({ value: { platform: 'linux' } as never }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__narsil-idea__${e.name}` } }))
  on('ui.open', (_, e) => {
    opened.push(String(e.title))
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => ({ value: undefined }))

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call({ tool: 'mcp__narsil-idea__project_mode', action: 'open', name: 'Desk Shelf' } as never)

  expect(String((ran as { result?: string }).result).startsWith('Started "Desk Shelf"')).toBe(true)
  expect(opened).toEqual(['Desk Shelf'])
  // The engine accepts a registered tool's result only as text (or content blocks).
  expect(typeof (ran as { result?: unknown }).result).toBe('string')

  const closed = await $.tool.call({ tool: 'mcp__narsil-idea__project_mode', action: 'close', force: true } as never)
  expect((closed as { result?: string }).result).toBe('Facilitator mode closed. The record stays in docs/project/.')
})

test('parallel record changes keep every change', async ($, on) => {
  const files = new Map<string, string>()
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'idea' } }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.root', () => ({ value: '/work' }))
  on('session.info', () => ({ value: { platform: 'linux' } as never }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__narsil-idea__${e.name}` } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'mcp__narsil-idea__project_mode', action: 'open', name: 'Desk Shelf' } as never)
  await Promise.all(['Plywood', 'Magnets', 'LED strip'].map(idea =>
    $.tool.call({ tool: 'mcp__narsil-idea__add_idea', text: idea } as never)))

  const record = [...files].find(([path]) => path.replace(/\\/g, '/').endsWith('docs/project/project.json'))?.[1]
  const ideas = (JSON.parse(record ?? '{}').ideas as Array<{ text: string }>).map(idea => idea.text).sort()
  expect(ideas).toEqual(['LED strip', 'Magnets', 'Plywood'])
})

test('changes sent while /idea is still opening the project wait for it', async ($, on) => {
  const files = new Map<string, string>()
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'idea' } }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.root', () => ({ value: '/work' }))
  on('session.info', () => ({ value: { platform: 'linux' } as never }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__narsil-idea__${e.name}` } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.after', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const [opened, ...added] = await Promise.all([
    $.command.run(idea('Desk Shelf')),
    $.tool.call({ tool: 'mcp__narsil-idea__add_idea', text: 'Plywood' } as never),
    $.tool.call({ tool: 'mcp__narsil-idea__add_idea', text: 'Magnets' } as never),
  ])

  expect(opened.text).toBe('Started "Desk Shelf" in docs/project/.')
  for (const result of added) expect(String((result as { result?: string }).result).startsWith('Idea ')).toBe(true)
  const record = [...files].find(([path]) => path.replace(/\\/g, '/').endsWith('docs/project/project.json'))?.[1]
  const ideas = (JSON.parse(record ?? '{}').ideas as Array<{ text: string }>).map(entry => entry.text)
  expect(ideas).toEqual(['Plywood', 'Magnets'])
})

test('a change that fails does not hold up the ones after it', async ($, on) => {
  const files = new Map<string, string>()
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'idea' } }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.root', () => ({ value: '/work' }))
  on('session.info', () => ({ value: { platform: 'linux' } as never }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__narsil-idea__${e.name}` } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ deny: 'the pane is gone' }))
  on('clock.after', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run(idea('Desk Shelf'))
  const closing = $.command.run(idea('cerrar forzar')).then(() => 'closed', () => 'failed')
  const adding = $.tool.call({ tool: 'mcp__narsil-idea__add_idea', text: 'Plywood' } as never)

  expect(await closing).toBe('failed')
  expect(String((await adding as { result?: string }).result).startsWith('Idea ')).toBe(true)
  const record = [...files].find(([path]) => path.replace(/\\/g, '/').endsWith('docs/project/project.json'))?.[1]
  expect((JSON.parse(record ?? '{}').ideas as Array<{ text: string }>).map(entry => entry.text)).toEqual(['Plywood'])
})

test('a slow thumbnail from /idea never replaces a newer concept image', async ($, on) => {
  const files = new Map<string, string>()
  const concept = { file: 'docs/project/concept.png', prompt: 'old castle' }
  // The engine hands the hooks absolute paths, shaped by the platform: match by their end.
  const find = (path: string) => [...files.keys()].find(key => path.replace(/\\/g, '/').endsWith(key))
  files.set('docs/project/project.json', JSON.stringify({
    version: 1, name: 'Desk Shelf', createdAt: '', updatedAt: '', brief: null,
    plan: [], ideas: [], nextSteps: [], files: [], concept,
  }))
  files.set('/downloads/new.png', 'png')
  let releaseOld: (stdout: string) => void = () => undefined
  let oldStarted: () => void = () => undefined
  const started = new Promise<void>(resolve => { oldStarted = resolve })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'idea' } }))
  on('fs.exists', (_, e) => ({ value: find(e.path) !== undefined || e.path.endsWith('concept.png') }))
  on('fs.read', (_, e) => ({ value: files.get(find(e.path) ?? '') ?? '' }))
  on('fs.write', (_, e) => {
    files.set(find(e.path) ?? e.path, e.text)
    return { value: undefined }
  })
  on('session.root', () => ({ value: '/work' }))
  on('session.info', () => ({ value: { platform: 'windows' } as never }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__narsil-idea__${e.name}` } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.after', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('process.run', async (_, e) => {
    const fresh = e.argv.includes('-CopyTo')
    const stdout = fresh ? '4 3 TkVX' : await new Promise<string>(resolve => { releaseOld = resolve; oldStarted() })
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run(idea(''))
  await started
  const savedImage = await $.tool.call({ tool: 'mcp__narsil-idea__save_concept_image', path: '/downloads/new.png', prompt: 'new castle' } as never)
  expect((savedImage as { result?: string }).result).toBe('Concept image saved as docs/project/concept.png.')
  releaseOld('4 3 T0xE')
  await new Promise<void>(resolve => setTimeout(resolve, 50))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const thumbnail = await ui.find({ type: 'Svg' })
  expect(String(thumbnail?.props.source).match(/base64,(\w+)/)?.[1]).toBe('TkVX')
  await ui.unmount()
})

test('the project does not close until it has a plan and next steps, then its ideas go to Anduril', async ($, on) => {
  const files = new Map<string, string>()
  const tasks: Array<Record<string, unknown>> = []
  let isPaneClosed = false
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'idea' } }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.root', () => ({ value: '/work' }))
  on('session.info', () => ({ value: { platform: 'linux' } as never }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__narsil-idea__${e.name}` } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => {
    isPaneClosed = true
    return { value: undefined }
  })
  on('tool.call', { tool: 'mcp__anduril__save_task' } as never, (_, e) => {
    tasks.push({ ...(e as Record<string, unknown>) })
    return { result: 'Task saved.' } as never
  })
  const call = async (tool: string, input: Record<string, unknown>) =>
    String(((await $.tool.call({ tool: `mcp__narsil-idea__${tool}`, ...input } as never)) as { result?: string }).result)

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await call('project_mode', { action: 'open', name: 'Desk Shelf' })
  await call('add_idea', { text: 'Castle towers' })
  await call('add_idea', { text: 'Magnetic bases' })
  const discarded = (await call('add_idea', { text: 'Glass doors' })).match(/Idea (\w+) added/)?.[1]
  await call('set_idea_status', { id: discarded, status: 'discarded' })

  const early = await call('project_mode', { action: 'close' })
  expect(early.startsWith('Not closed: the project still needs a plan and next steps.')).toBe(true)
  expect(isPaneClosed).toBe(false)
  expect(tasks).toEqual([])

  await call('save_plan', { steps: ['Measure the desk', 'Draw the towers'] })
  await call('set_next_steps', { steps: ['Buy plywood'] })
  const closed = await call('project_mode', { action: 'close' })

  expect(closed).toBe('Facilitator mode closed. The record stays in docs/project/.\nSent 2 ideas to Anduril as tasks of the project "Desk Shelf".')
  expect(isPaneClosed).toBe(true)
  expect(tasks.map(task => [task.name, task.project])).toEqual([
    ['Castle towers', 'Desk Shelf'],
    ['Magnetic bases', 'Desk Shelf'],
  ])

  const again = await call('project_mode', { action: 'close' })
  expect(again).toBe('Facilitator mode closed. The record stays in docs/project/.')
  expect(tasks.length).toBe(2)
})

test('/idea cerrar asks Claude to finish the plan first, and forzar closes anyway', async ($, on) => {
  const files = new Map<string, string>()
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'idea' } }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.root', () => ({ value: '/work' }))
  on('session.info', () => ({ value: { platform: 'linux' } as never }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__narsil-idea__${e.name}` } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('clock.after', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run(idea('Desk Shelf'))
  const held = await $.command.run(idea('cerrar'))
  expect(held.text).toBe('"Desk Shelf" still needs a plan and next steps: asking Claude to finish them. /idea cerrar forzar closes anyway.')

  const forced = await $.command.run(idea('cerrar forzar'))
  expect(forced.text).toBe('Facilitator mode closed. The record stays in docs/project/.')
})

test('closing without Anduril keeps the ideas to send next time', async ($, on) => {
  const files = new Map<string, string>()
  let isAndurilUp = false
  const tasks: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'idea' } }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.root', () => ({ value: '/work' }))
  on('session.info', () => ({ value: { platform: 'linux' } as never }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__narsil-idea__${e.name}` } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('tool.call', { tool: 'mcp__anduril__save_task' } as never, (_, e) => {
    if (!isAndurilUp) throw new Error('no tool is named mcp__anduril__save_task')
    tasks.push(String((e as { name?: string }).name))
    return { result: 'Task saved.' } as never
  })
  const call = async (tool: string, input: Record<string, unknown>) =>
    String(((await $.tool.call({ tool: `mcp__narsil-idea__${tool}`, ...input } as never)) as { result?: string }).result)

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await call('project_mode', { action: 'open', name: 'Desk Shelf' })
  await call('add_idea', { text: 'Castle towers' })
  await call('save_plan', { steps: ['Measure the desk'] })
  await call('set_next_steps', { steps: ['Buy plywood'] })

  const offline = await call('project_mode', { action: 'close' })
  // A missing tool rejects the call; the reason is the engine's own wording.
  expect(offline.startsWith('Facilitator mode closed. The record stays in docs/project/.\nAnduril did not take the ideas (')).toBe(true)
  expect(offline.endsWith('); closing again sends them.')).toBe(true)
  expect(tasks).toEqual([])

  isAndurilUp = true
  const online = await call('project_mode', { action: 'close' })
  expect(online).toBe('Facilitator mode closed. The record stays in docs/project/.\nSent 1 idea to Anduril as tasks of the project "Desk Shelf".')
  expect(tasks).toEqual(['Castle towers'])
})
