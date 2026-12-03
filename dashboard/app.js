// Draws the project record that the narsil-idea mod keeps in docs/project/project.json,
// and redraws it whenever the server says the record changed.
const $ = id => document.getElementById(id)
const PANELS = ['brief', 'files', 'ideas', 'plan', 'tasks']
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
const empty = text => el('p', 'empty', text)

// One renderer per panel; each returns the panel's content from the record.
const RENDER = {
  brief(project) {
    const brief = project.brief
    if (!brief) return empty('No brief yet.')
    const list = el('dl')
    for (const [label, value] of [['Problem', brief.problem], ['Goal', brief.goal], ['Audience', brief.audience]]) {
      if (value) list.append(el('dt', '', label), el('dd', '', value))
    }
    if (brief.constraints?.length) {
      const items = el('ul')
      for (const constraint of brief.constraints) items.append(el('li', '', constraint))
      const dd = el('dd')
      dd.append(items)
      list.append(el('dt', '', 'Constraints'), dd)
    }
    return list
  },
  files(project) {
    if (!project.files?.length) return empty('No files attached.')
    const list = el('ul', 'files')
    for (const file of project.files) {
      const item = el('li')
      item.append(el('code', '', file.path))
      if (file.note) item.append(el('span', 'note', file.note))
      list.append(item)
    }
    return list
  },
  ideas(project) {
    if (!project.ideas?.length) return empty('No ideas yet.')
    const sent = new Set(project.sentToAnduril ?? [])
    const list = el('ul', 'ideas')
    const order = { chosen: 0, open: 1, discarded: 2 }
    for (const idea of [...project.ideas].sort((a, b) => order[a.status] - order[b.status])) {
      const item = el('li', `idea ${idea.status}`)
      item.append(el('span', 'mark', { chosen: '✓', open: '○', discarded: '✗' }[idea.status] ?? '○'), el('span', 'text', idea.text))
      if (sent.has(idea.id)) item.append(el('span', 'badge', 'Anduril'))
      list.append(item)
    }
    return list
  },
  plan(project) {
    if (!project.plan?.length) return empty('No plan yet.')
    const list = el('ol')
    for (const step of project.plan) list.append(el('li', '', step))
    return list
  },
  tasks(project) {
    if (!project.nextSteps?.length) return empty('No next steps yet.')
    const list = el('ul', 'tasks')
    for (const step of project.nextSteps) list.append(el('li', '', step))
    return list
  },
}

let shown = {}

function render(project) {
  document.title = `${project.name} · Narsil Idea`
  $('projectName').textContent = project.name
  $('updated').textContent = project.updatedAt ? `Updated ${new Date(project.updatedAt).toLocaleString()}` : ''

  const counts = { chosen: 0, open: 0, discarded: 0 }
  for (const idea of project.ideas ?? []) counts[idea.status] = (counts[idea.status] ?? 0) + 1
  $('ideasCount').textContent = project.ideas?.length ? `${counts.chosen} chosen · ${counts.open} open · ${counts.discarded} discarded` : ''

  const missing = [...(project.plan?.length ? [] : ['a plan']), ...(project.nextSteps?.length ? [] : ['next steps'])]
  $('closeGate').hidden = missing.length === 0
  $('closeGate').textContent = missing.length ? `Still needs ${missing.join(' and ')} before it can close.` : ''

  // A panel whose content changed glows for a moment, so a saved change is easy to spot.
  const next = {}
  for (const name of PANELS) {
    const content = RENDER[name](project)
    next[name] = content.outerHTML
    if (next[name] === shown[name]) continue
    $(name).replaceChildren(content)
    const panel = $(name).closest('.panel')
    if (shown[name] !== undefined) {
      panel.classList.add('is-fresh')
      setTimeout(() => panel.classList.remove('is-fresh'), 4000)
    }
  }
  shown = next

  const concept = $('concept')
  if (project.concept) {
    const source = `/concept?v=${encodeURIComponent(project.updatedAt ?? '')}`
    if (concept.getAttribute('src') !== source) concept.src = source
    concept.alt = `Concept image: ${project.concept.prompt}`
    concept.hidden = false
    $('orb').href = source
  } else {
    concept.hidden = true
    $('orb').removeAttribute('href')
  }
  requestAnimationFrame(drawLinks)
}

async function load() {
  const response = await fetch('/project.json', { cache: 'no-store' })
  if (!response.ok) {
    $('projectName').textContent = 'No project yet'
    $('updated').textContent = 'Start one with /idea <project name>.'
    return
  }
  render(await response.json())
}

function setConnection(state, label) {
  $('connection').dataset.state = state
  $('connectionLabel').textContent = label
}

// The orb sits where Ada's does on its project board.
function orbLayout() {
  if (innerWidth <= 1000) return { x: innerWidth / 2, y: 0, radius: 115 }
  return { x: innerWidth * .427, y: innerHeight * .457, radius: Math.min(innerWidth * .15, innerHeight * .25) }
}

function placeOrb() {
  const { x, y, radius } = orbLayout()
  const orb = $('orb')
  orb.style.left = `${x}px`
  orb.style.top = `${y}px`
  orb.style.width = orb.style.height = `${radius * 2}px`
  const canvas = $('orbCanvas')
  const scale = devicePixelRatio || 1
  canvas.width = canvas.height = Math.round(radius * 2 * scale)
}

const particles = Array.from({ length: 110 }, () => ({ angle: Math.random() * Math.PI * 2, speed: .08 + Math.random() * .25, lift: Math.random(), size: .6 + Math.random() * 1.4 }))

function drawOrb(time) {
  const canvas = $('orbCanvas')
  const context = canvas.getContext('2d')
  const size = canvas.width
  const center = size / 2
  const radius = size / 2
  const t = reducedMotion.matches ? 0 : time / 1000
  context.clearRect(0, 0, size, size)

  const glow = context.createRadialGradient(center, center, radius * .2, center, center, radius)
  glow.addColorStop(0, 'rgba(89, 237, 227, .22)')
  glow.addColorStop(.55, 'rgba(89, 237, 227, .07)')
  glow.addColorStop(1, 'rgba(89, 237, 227, 0)')
  context.fillStyle = glow
  context.fillRect(0, 0, size, size)

  for (let ring = 0; ring < 3; ring++) {
    context.save()
    context.translate(center, center)
    context.rotate(t * (ring % 2 ? -.18 : .12) + ring)
    context.scale(1, .32 + ring * .22)
    context.beginPath()
    context.arc(0, 0, radius * (.7 + ring * .09), 0, Math.PI * 2)
    context.restore()
    context.setLineDash([radius * .09, radius * .05])
    context.strokeStyle = `rgba(89, 237, 227, ${.5 - ring * .12})`
    context.lineWidth = Math.max(1, radius * .008)
    context.stroke()
  }
  context.setLineDash([])

  for (const particle of particles) {
    const angle = particle.angle + t * particle.speed
    const distance = radius * (.74 + .2 * Math.sin(t * .6 + particle.lift * 6))
    context.fillStyle = `rgba(160, 255, 248, ${.25 + .5 * particle.lift})`
    context.beginPath()
    context.arc(center + Math.cos(angle) * distance, center + Math.sin(angle) * distance * .9, particle.size * (size / 400), 0, Math.PI * 2)
    context.fill()
  }

  if ($('concept').hidden) {
    const core = context.createRadialGradient(center, center, 0, center, center, radius * .34)
    core.addColorStop(0, 'rgba(220, 255, 251, .95)')
    core.addColorStop(.35, 'rgba(89, 237, 227, .55)')
    core.addColorStop(1, 'rgba(89, 237, 227, 0)')
    context.fillStyle = core
    context.beginPath()
    context.arc(center, center, radius * .34, 0, Math.PI * 2)
    context.fill()
  }
  if (!reducedMotion.matches) requestAnimationFrame(drawOrb)
}

// A curve from the orb's edge to the side of each panel that faces it.
function drawLinks() {
  const svg = $('links')
  if (innerWidth <= 1000) return svg.replaceChildren()
  const board = $('board').getBoundingClientRect()
  const orb = orbLayout()
  const cx = orb.x - board.x
  const cy = orb.y - board.y
  svg.setAttribute('viewBox', `0 0 ${board.width} ${board.height}`)
  svg.replaceChildren()
  PANELS.forEach((name, index) => {
    const panel = $(name).closest('.panel')
    const box = { x: panel.offsetLeft, y: panel.offsetTop, width: panel.offsetWidth, height: panel.offsetHeight }
    const isBelow = name === 'tasks'
    const x = isBelow ? box.x + box.width * .5 : box.x + (box.x + box.width / 2 < cx ? box.width : 0)
    const y = isBelow ? box.y : box.y + box.height * ({ plan: .28, brief: .74 }[name] ?? .5)
    const angle = Math.atan2(y - cy, x - cx)
    const sx = cx + Math.cos(angle) * orb.radius * .62
    const sy = cy + Math.sin(angle) * orb.radius * .62
    const d = isBelow
      ? `M ${sx} ${sy} C ${sx} ${y - 25}, ${x} ${y - 40}, ${x} ${y}`
      : `M ${sx} ${sy} C ${(sx + x) / 2} ${sy}, ${(sx + x) / 2} ${y}, ${x} ${y}`
    const group = document.createElementNS(svg.namespaceURI, 'g')
    group.style.color = getComputedStyle(panel).getPropertyValue('--accent')
    for (const className of ['line', 'pulse']) {
      const path = document.createElementNS(svg.namespaceURI, 'path')
      path.setAttribute('d', d)
      path.setAttribute('class', className)
      path.setAttribute('pathLength', '1000')
      path.style.animationDelay = `${index * -.7}s`
      group.append(path)
    }
    const dot = document.createElementNS(svg.namespaceURI, 'circle')
    dot.setAttribute('cx', x)
    dot.setAttribute('cy', y)
    dot.setAttribute('r', '4')
    group.append(dot)
    svg.append(group)
  })
}

function layout() {
  placeOrb()
  drawLinks()
  if (reducedMotion.matches) drawOrb(0)
}

addEventListener('resize', () => requestAnimationFrame(layout))
layout()
requestAnimationFrame(drawOrb)
void load()

const events = new EventSource('/events')
events.onopen = () => {
  setConnection('live', 'Live')
  void load()
}
events.onmessage = () => void load()
// The server stops when the facilitator mode closes; the page keeps the last record.
events.onerror = () => setConnection('lost', 'Disconnected: run /idea to reopen')
