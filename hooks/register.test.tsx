import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

// The engine stamps origin and presentation on a typed command; a test leaves them out.
const idea = (args: string) => ({ command: 'idea', args }) as never

type On = Parameters<TestBody>[1]

// What the engine does for the mod in every test: files in memory, a dashboard
// server that starts and stays up, a browser that opens. Each test adds its own hooks.
function engine(on: On, options: { failFirstWrite?: boolean; noServer?: boolean } = {}) {
  const files = new Map<string, string>()
  const spawned: string[][] = []
  const opened: string[][] = []
  const tools: string[] = []
  const submitted: string[] = []
  let writes = 0
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'idea' } }))
  // The engine hands the hooks absolute paths, shaped by the platform: match a seeded path by its end.
  const find = (path: string) => (files.has(path) ? path : [...files.keys()].find(key => path.replace(/\\/g, '/').endsWith(key)))
  on('fs.exists', (_, e) => ({ value: find(e.path) !== undefined }))
  on('fs.read', (_, e) => ({ value: files.get(find(e.path) ?? '') ?? '' }))
  on('fs.write', (_, e) => {
    if (options.failFirstWrite && writes++ === 0) return { deny: 'the disk is full' }
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.root', () => ({ value: '/work' }))
  on('session.info', () => ({ value: { platform: 'linux' } as never }))
  on('tool.register', (_, e) => {
    tools.push(e.name)
    return { value: { tool: `mcp__narsil-idea__${e.name}` } }
  })
  on('clock.after', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)
    return { text: e.text }
  })
  // Without a server (Node missing) nothing answers the spawn and its stream rejects, as the engine's does.
  if (!options.noServer) on('process.spawn', async function* (_: unknown, e: { argv: readonly string[] }) {
    spawned.push([...e.argv])
    yield { stream: 'stdout', text: `listening ${41_000 + spawned.length}\n` } as never
    // The server runs until the mod stops it.
    await new Promise(() => undefined)
  } as never)
  on('process.run', (_, e) => {
    opened.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const saved = (suffix: string) => [...files].find(([path]) => path.replace(/\\/g, '/').endsWith(suffix))?.[1]
  const ideas = () => (JSON.parse(saved('docs/project/project.json') ?? '{}').ideas as Array<{ text: string }>).map(entry => entry.text)
  return { files, spawned, opened, tools, submitted, saved, ideas }
}

test('/idea <name> saves the record, opens the dashboard in the browser and starts facilitating', async ($, on) => {
  const mod = engine(on)

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run(idea('Desk Shelf'))

  expect(ran.text).toBe('Started "Desk Shelf" in docs/project/.\nDashboard: http://127.0.0.1:41001/')
  expect(JSON.parse(mod.saved('docs/project/project.json') ?? '{}').name).toBe('Desk Shelf')
  expect(mod.saved('docs/project/PROJECT.md')?.startsWith('# Desk Shelf')).toBe(true)
  expect(mod.spawned.length).toBe(1)
  expect(mod.spawned[0]?.[0]).toBe('node')
  expect(mod.spawned[0]?.[1]?.replace(/\\/g, '/').endsWith('/dashboard/server.mjs')).toBe(true)
  expect(mod.spawned[0]?.[2]).toBe('/work')
  expect(mod.opened).toEqual([['xdg-open', 'http://127.0.0.1:41001/']])
  expect(mod.tools).toContain('save_brief')
  expect(mod.tools).toContain('project_mode')

  const again = await $.command.run(idea('Another name'))
  expect(again.text).toBe('This folder already holds the project "Desk Shelf". Run /idea to resume it.')
})

test('the dashboard keeps one server while the mode is on, and closing stops it', async ($, on) => {
  const mod = engine(on)

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run(idea('Desk Shelf'))
  const resumed = await $.command.run(idea(''))
  expect(resumed.text).toBe('Resumed "Desk Shelf" in docs/project/.\nDashboard: http://127.0.0.1:41001/')
  expect(mod.spawned.length).toBe(1)
  expect(mod.opened.length).toBe(2)

  await $.command.run(idea('cerrar forzar'))
  await $.command.run(idea(''))
  expect(mod.spawned.length).toBe(2)
})

test('the mode opens even when the dashboard cannot start', async ($, on) => {
  const mod = engine(on, { noServer: true })

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run(idea('Desk Shelf'))

  expect(ran.text?.startsWith('Started "Desk Shelf" in docs/project/.\nThe dashboard did not open (')).toBe(true)
  expect(ran.text?.endsWith('); the record is in docs/project/PROJECT.md.')).toBe(true)
  expect(mod.opened).toEqual([])
  expect(mod.tools).toContain('save_brief')
})

test('project_mode opens a project from a request in plain words', async ($, on) => {
  const mod = engine(on)

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call({ tool: 'mcp__narsil-idea__project_mode', action: 'open', name: 'Desk Shelf' } as never)

  expect(String((ran as { result?: string }).result).startsWith('Started "Desk Shelf" in docs/project/.\nDashboard: http://127.0.0.1:41001/')).toBe(true)
  expect(mod.opened).toEqual([['xdg-open', 'http://127.0.0.1:41001/']])
  // The engine accepts a registered tool's result only as text (or content blocks).
  expect(typeof (ran as { result?: unknown }).result).toBe('string')

  const closed = await $.tool.call({ tool: 'mcp__narsil-idea__project_mode', action: 'close', force: true } as never)
  expect((closed as { result?: string }).result).toBe('Facilitator mode closed. The record stays in docs/project/.')
})

test('parallel record changes keep every change', async ($, on) => {
  const mod = engine(on)

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'mcp__narsil-idea__project_mode', action: 'open', name: 'Desk Shelf' } as never)
  await Promise.all(['Plywood', 'Magnets', 'LED strip'].map(text =>
    $.tool.call({ tool: 'mcp__narsil-idea__add_idea', text } as never)))

  expect(mod.ideas().sort()).toEqual(['LED strip', 'Magnets', 'Plywood'])
})

test('changes sent while /idea is still opening the project wait for it', async ($, on) => {
  const mod = engine(on)

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const [opened, ...added] = await Promise.all([
    $.command.run(idea('Desk Shelf')),
    $.tool.call({ tool: 'mcp__narsil-idea__add_idea', text: 'Plywood' } as never),
    $.tool.call({ tool: 'mcp__narsil-idea__add_idea', text: 'Magnets' } as never),
  ])

  expect(opened.text?.startsWith('Started "Desk Shelf" in docs/project/.')).toBe(true)
  for (const result of added) expect(String((result as { result?: string }).result).startsWith('Idea ')).toBe(true)
  expect(mod.ideas()).toEqual(['Plywood', 'Magnets'])
})

test('a change that fails does not hold up the ones after it', async ($, on) => {
  engine(on, { failFirstWrite: true })

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const failing = $.command.run(idea('Desk Shelf')).then(() => 'opened', () => 'failed')
  const retrying = $.command.run(idea('Desk Shelf'))

  expect(await failing).toBe('failed')
  expect((await retrying).text?.startsWith('Started "Desk Shelf" in docs/project/.')).toBe(true)
})

test('the project does not close until it has a plan and next steps, then its ideas go to Anduril', async ($, on) => {
  const mod = engine(on)
  const tasks: Array<Record<string, unknown>> = []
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
  expect(tasks).toEqual([])

  await call('save_plan', { steps: ['Measure the desk', 'Draw the towers'] })
  await call('set_next_steps', { steps: ['Buy plywood'] })
  const closed = await call('project_mode', { action: 'close' })

  expect(closed).toBe('Facilitator mode closed. The record stays in docs/project/.\nSent 5 tasks to Anduril under the project "Desk Shelf": 1 next step, 2 plan steps and 2 ideas.')
  expect(tasks.map(task => [task.name, task.project])).toEqual([
    ['Buy plywood', 'Desk Shelf'],
    ['Measure the desk', 'Desk Shelf'],
    ['Draw the towers', 'Desk Shelf'],
    ['Castle towers', 'Desk Shelf'],
    ['Magnetic bases', 'Desk Shelf'],
  ])
  expect(tasks.map(task => task.description)).toEqual([
    'Next step of the project "Desk Shelf" (narsil-idea).',
    'Plan step 1 of 2 of the project "Desk Shelf" (narsil-idea).',
    'Plan step 2 of 2 of the project "Desk Shelf" (narsil-idea).',
    'Idea (open) from the project "Desk Shelf" (narsil-idea).',
    'Idea (open) from the project "Desk Shelf" (narsil-idea).',
  ])

  const again = await call('project_mode', { action: 'close' })
  expect(again).toBe('Facilitator mode closed. The record stays in docs/project/.')
  expect(tasks.length).toBe(5)
  expect(mod.spawned.length).toBe(1)
})

test('/idea cerrar asks Claude to finish the plan first, and forzar closes anyway', async ($, on) => {
  engine(on)

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run(idea('Desk Shelf'))
  const held = await $.command.run(idea('cerrar'))
  expect(held.text).toBe('"Desk Shelf" still needs a plan and next steps: asking Claude to finish them. /idea cerrar forzar closes anyway.')

  const forced = await $.command.run(idea('cerrar forzar'))
  expect(forced.text).toBe('Facilitator mode closed. The record stays in docs/project/.')
})

test('closing without Anduril keeps the ideas to send next time', async ($, on) => {
  engine(on)
  let isAndurilUp = false
  const tasks: string[] = []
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
  expect(offline.startsWith('Facilitator mode closed. The record stays in docs/project/.\nAnduril did not take the tasks (')).toBe(true)
  expect(offline.endsWith('); closing again sends them.')).toBe(true)
  expect(tasks).toEqual([])

  isAndurilUp = true
  const online = await call('project_mode', { action: 'close' })
  expect(online).toBe('Facilitator mode closed. The record stays in docs/project/.\nSent 3 tasks to Anduril under the project "Desk Shelf": 1 next step, 1 plan step and 1 idea.')
  expect(tasks).toEqual(['Buy plywood', 'Measure the desk', 'Castle towers'])
})

test('a concept image is copied into the record folder', async ($, on) => {
  const mod = engine(on)
  mod.files.set('/downloads/castle.png', 'png')

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run(idea('Desk Shelf'))
  const saved = await $.tool.call({ tool: 'mcp__narsil-idea__save_concept_image', path: '/downloads/castle.png', prompt: 'castle' } as never)

  expect((saved as { result?: string }).result).toBe('Concept image saved as docs/project/concept.png.')
  const copy = mod.opened.find(argv => argv[0] === 'node')
  expect(copy?.slice(-2)).toEqual(['/downloads/castle.png', '/work/docs/project/concept.png'])
  expect(JSON.parse(mod.saved('docs/project/project.json') ?? '{}').concept.file).toBe('docs/project/concept.png')
})

test('closing without sending leaves Anduril alone until a later close sends', async ($, on) => {
  engine(on)
  const tasks: string[] = []
  on('tool.call', { tool: 'mcp__anduril__save_task' } as never, (_, e) => {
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

  const quiet = await call('project_mode', { action: 'close', sendToAnduril: false })
  expect(quiet).toBe('Facilitator mode closed. The record stays in docs/project/.\nNothing was sent to Anduril, as asked; a later close sends it.')
  expect(tasks).toEqual([])

  const later = await call('project_mode', { action: 'close' })
  expect(later).toBe('Facilitator mode closed. The record stays in docs/project/.\nSent 3 tasks to Anduril under the project "Desk Shelf": 1 next step, 1 plan step and 1 idea.')
})

test('/idea cerrar sin enviar closes without Anduril, with forzar too', async ($, on) => {
  engine(on)
  const tasks: string[] = []
  on('tool.call', { tool: 'mcp__anduril__save_task' } as never, (_, e) => {
    tasks.push(String((e as { name?: string }).name))
    return { result: 'Task saved.' } as never
  })

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run(idea('Desk Shelf'))
  await $.tool.call({ tool: 'mcp__narsil-idea__add_idea', text: 'Castle towers' } as never)

  const held = await $.command.run(idea('cerrar sin enviar'))
  expect(held.text).toBe('"Desk Shelf" still needs a plan and next steps: asking Claude to finish them. /idea cerrar forzar closes anyway.')

  const closed = await $.command.run(idea('cerrar forzar sin enviar'))
  expect(closed.text).toBe('Facilitator mode closed. The record stays in docs/project/.\nNothing was sent to Anduril, as asked; a later close sends it.')
  expect(tasks).toEqual([])
})
