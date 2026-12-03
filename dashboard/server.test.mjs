// Run with: node --test dashboard/
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const server = join(dirname(fileURLToPath(import.meta.url)), 'server.mjs')
const record = (fields = {}) => JSON.stringify({ version: 1, name: 'Desk Shelf', ideas: [], ...fields })

async function start(root) {
  const child = spawn(process.execPath, [server, root, '0'], { stdio: ['ignore', 'pipe', 'inherit'] })
  const port = await new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      const found = String(chunk).match(/listening (\d+)/)
      if (found) resolve(Number(found[1]))
    })
    child.on('exit', code => reject(new Error(`server exited with ${code}`)))
  })
  return { url: `http://127.0.0.1:${port}`, port, stop: () => child.kill() }
}

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'narsil-idea-'))
  await mkdir(join(root, 'docs/project'), { recursive: true })
  await writeFile(join(root, 'docs/project/project.json'), record())
  return root
}

test('serves the page and the project record', async t => {
  const root = await project()
  const dashboard = await start(root)
  t.after(async () => { dashboard.stop(); await rm(root, { recursive: true, force: true }) })

  const page = await fetch(`${dashboard.url}/`)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type'), /text\/html/)
  assert.match(await page.text(), /<script type="module" src="app.js">/)

  const data = await fetch(`${dashboard.url}/project.json`)
  assert.equal(data.status, 200)
  assert.equal((await data.json()).name, 'Desk Shelf')
})

test('serves the concept image only from the record folder', async t => {
  const root = await project()
  const dashboard = await start(root)
  t.after(async () => { dashboard.stop(); await rm(root, { recursive: true, force: true }) })

  assert.equal((await fetch(`${dashboard.url}/concept`)).status, 404)

  await writeFile(join(root, 'docs/project/concept.png'), 'png-bytes')
  await writeFile(join(root, 'docs/project/project.json'), record({ concept: { file: 'docs/project/concept.png', prompt: 'castle' } }))
  const image = await fetch(`${dashboard.url}/concept`)
  assert.equal(image.status, 200)
  assert.equal(image.headers.get('content-type'), 'image/png')
  assert.equal(await image.text(), 'png-bytes')

  await writeFile(join(root, 'secret.png'), 'secret')
  await writeFile(join(root, 'docs/project/project.json'), record({ concept: { file: 'secret.png', prompt: 'x' } }))
  assert.equal((await fetch(`${dashboard.url}/concept`)).status, 404)
})

test('refuses other hosts and other paths', async t => {
  const root = await project()
  const dashboard = await start(root)
  t.after(async () => { dashboard.stop(); await rm(root, { recursive: true, force: true }) })

  assert.equal((await fetch(`${dashboard.url}/../secret.png`)).status, 404)
  assert.equal((await fetch(`${dashboard.url}/docs/project/project.json`)).status, 404)
  // A page on another site that resolves its own name to 127.0.0.1 still sends its own Host.
  const { request } = await import('node:http')
  const status = await new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port: dashboard.port, path: '/project.json', headers: { host: 'evil.example' } }, res => resolve(res.statusCode))
      .on('error', reject).end()
  })
  assert.equal(status, 403)
})

test('tells the page when the record changes', async t => {
  const root = await project()
  const dashboard = await start(root)
  const controller = new AbortController()
  t.after(async () => { controller.abort(); dashboard.stop(); await rm(root, { recursive: true, force: true }) })

  const events = await fetch(`${dashboard.url}/events`, { signal: controller.signal })
  assert.match(events.headers.get('content-type'), /text\/event-stream/)
  const reader = events.body.getReader()
  await reader.read()
  await writeFile(join(root, 'docs/project/project.json'), record({ name: 'Desk Shelf 2' }))
  const timeout = new Promise(resolve => setTimeout(() => resolve({ value: undefined, done: true }), 5000))
  let text = ''
  while (!text.includes('data: change')) {
    const { value, done } = await Promise.race([reader.read(), timeout])
    if (done) break
    text += new TextDecoder().decode(value)
  }
  assert.match(text, /data: change/)
})

test('takes another port when the one asked for is busy', async t => {
  const root = await project()
  const first = await start(root)
  const child = spawn(process.execPath, [server, root, String(first.port)], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(async () => { first.stop(); child.kill(); await rm(root, { recursive: true, force: true }) })
  const port = await new Promise(resolve => child.stdout.on('data', chunk => resolve(Number(String(chunk).match(/listening (\d+)/)?.[1]))))
  assert.notEqual(port, first.port)
  assert.ok(port > 0)
})
