import { expect, test } from 'claude-code/testing'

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

  const closed = await $.tool.call({ tool: 'mcp__narsil-idea__project_mode', action: 'close' } as never)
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
