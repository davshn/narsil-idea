// The narsil-idea dashboard: serves the page beside this file and the project
// record of one folder, on 127.0.0.1 only, and tells open pages when the record
// changes. Usage: node server.mjs <project folder> [port]
// Prints "listening <port>" once it serves; a busy port falls back to a free one.
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const [root = process.cwd(), wanted = '0'] = process.argv.slice(2)
const recordDir = resolve(root, 'docs/project')
const recordFile = join(recordDir, 'project.json')

const ASSETS = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' }
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

async function send(res, file) {
  try {
    const body = await readFile(file)
    res.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' })
    res.end(body)
  } catch {
    res.writeHead(404).end()
  }
}

// The concept image is whatever the record names, as long as it lives in the record's folder.
async function conceptFile() {
  try {
    const file = JSON.parse(await readFile(recordFile, 'utf8')).concept?.file
    const path = typeof file === 'string' ? resolve(root, file) : ''
    return path.startsWith(recordDir + sep) && extname(path).toLowerCase() in TYPES ? path : ''
  } catch {
    return ''
  }
}

const pages = new Set()
const changedAt = () => stat(recordFile).then(info => info.mtimeMs, () => 0)
// Read before serving, so a change made right after the first page connects is still news.
let lastChange = await changedAt()

// Polling the record's time stamp behaves the same on every system, where
// file watchers differ; a change reaches the page within a second.
setInterval(async () => {
  const changed = await changedAt()
  if (changed === lastChange) return
  lastChange = changed
  for (const page of pages) page.write('data: change\n\n')
}, 500)

const server = createServer(async (req, res) => {
  const port = server.address()?.port
  // Only this machine's own names: a site that points its name at 127.0.0.1 still sends its own Host.
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host ?? '')) return res.writeHead(403).end()
  if (req.method !== 'GET') return res.writeHead(405).end()
  const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
  if (path in ASSETS) return send(res, join(here, ASSETS[path]))
  if (path === '/project.json') return send(res, recordFile)
  if (path === '/concept') {
    const file = await conceptFile()
    return file ? send(res, file) : res.writeHead(404).end()
  }
  if (path === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    res.write('retry: 1000\n\n')
    pages.add(res)
    req.on('close', () => pages.delete(res))
    return
  }
  res.writeHead(404).end()
})

server.on('listening', () => console.log(`listening ${server.address().port}`))
server.on('error', error => {
  if (error.code === 'EADDRINUSE' && wanted !== '0') return server.listen(0, '127.0.0.1')
  console.error(`narsil-idea dashboard: ${error.message}`)
  process.exit(1)
})
server.listen(Number(wanted) || 0, '127.0.0.1')
