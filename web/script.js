const login = document.getElementById('login')
const hero = document.getElementById('hero')
const loginMessage = document.getElementById('loginMessage')
const who = document.getElementById('who')
const logoutButton = document.getElementById('logout')
const serverPick = document.getElementById('serverPick')
const licenses = document.getElementById('licenses')
const fields = document.getElementById('fields')
const bar = document.getElementById('bar')
const message = document.getElementById('message')
const intro = who.textContent
let password = sessionStorage.getItem('panelPassword')
let data
let discord = null
let owner = false
let name = null
let serverId = ''
let version = ''
let unsaved = false

const kind = value => Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value

const tips = {
  __proto__: null,
  repos: 'GitHub owners or owner/repo names to watch. An owner watches every repo they have.',
  excludedRepos: 'owner/repo names to skip, even when their owner is watched.',
  officialRepos: 'Repos whose pull requests count as official. They go to the officialPulls channels and the Engine PR forum.',
  branch: 'Only watch this branch. Leave empty to watch every branch.',
  tracked: 'Workflows shown under each commit with their pass or fail status. These don\'t get their own run messages.',
  name: 'The exact workflow name, as it shows on GitHub Actions.',
  emoji: 'Shown next to the workflow name. For a custom emoji use the full code, like <:windows:123>.',
  pollSeconds: 'Seconds between GitHub checks. Keep it at 2 or more. A change applies after the current check.',
  allowedRoles: 'Role IDs that can use the bot\'s slash commands.',
  noCommentGuilds: 'Server IDs whose general channels don\'t get comment updates.',
  noComments: 'Don\'t send comment updates to this server\'s general channels. Channels under routes > comments still get them.',
  channels: 'Channels that get every update not already sent to a routed channel in the same server.',
  routes: 'Channels for one kind of update each. A server with a routed channel skips its general channels for that kind.',
  commits: 'Channels for pushed commits.',
  officialPulls: 'Channels for pull requests on official repos.',
  unofficialPulls: 'Channels for pull requests on forks.',
  comments: 'Channels for issue, pull request and review comments.',
  commitChannels: 'Extra commit channels per repo. Use owner/repo, or just an owner to catch the rest of their repos. /setup commits fills them with older commits.',
  'commitChannels.*': key => key.includes('/') ? `Channel for commits from ${key}.` : `Channel for commits from ${key} repos that don't have their own entry.`,
  forums: 'Forum channels where threads are made for pull requests and issues.',
  'forums.*': key => ({ 'Engine PR': 'Threads for pull requests on official repos.', 'Library-Fork PR': 'Threads for pull requests on forks.', Issues: 'Threads for issues.' })[key] ?? 'Threads of this type.',
  channel: 'The forum channel.',
  tags: 'Forum tag IDs set on a thread when it closes. /setup forums fills these in.',
  'tags.*': key => ({ 'Accepted/Merged': 'Forum tag ID set when the pull request is merged.', Rejected: 'Forum tag ID set when the pull request is closed without merging.', Closed: 'Forum tag ID set when the issue is closed.' })[key] ?? `Forum tag ID for "${key}".`,
  labels: 'Forum tag IDs that match GitHub labels. /setup forums fills these in.',
  'labels.*': key => `Forum tag ID used for the GitHub label "${key}".`,
  bugSync: 'Mirrors bug report threads between two forums. Both have to be set for it to run.',
  publicForum: 'The public server\'s bug report forum.',
  devForum: 'The dev server\'s bug report forum.'
}

const channelFields = {
  __proto__: null,
  channels: 'text',
  'routes.*': 'text',
  'commitChannels.*': 'text',
  channel: 'forum',
  publicForum: 'forum',
  devForum: 'forum'
}

function lookup(table, parent, key) {
  const found = table[`${parent}.${key}`] ?? table[`${parent}.*`] ?? table[key]
  return typeof found === 'function' ? found(key) : found
}

function el(tag, props, children = []) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

function say(text, tone = '') {
  message.textContent = text
  message.className = tone
}

function changed() {
  unsaved = true
  say('Unsaved changes.')
}

const ends = time => time === null ? 'never runs out' : `${time > Date.now() ? 'runs out' : 'ran out'} on ${new Date(time).toLocaleDateString(undefined, { dateStyle: 'medium' })}`

function blank(value) {
  if (kind(value) === 'array') return []
  if (kind(value) === 'object') return Object.fromEntries(Object.keys(value).map(key => [key, blank(value[key])]))
  return { string: '', number: 0, boolean: false }[kind(value)]
}

function rows(obj, parent = '') {
  return Object.entries(obj).map(([key, value]) => {
    const group = kind(value) === 'object'
    const name = el(group ? 'summary' : 'span', { className: group ? '' : 'key', textContent: key })
    const text = lookup(tips, parent, key)
    if (text) name.dataset.tip = text
    if (group) return el('details', { open: true }, [name, ...rows(value, key)])
    return el(kind(value) === 'array' ? 'div' : 'label', { className: 'row' }, [name, field(value, next => obj[key] = next, lookup(channelFields, parent, key))])
  })
}

function field(value, set, pick) {
  if (kind(value) === 'array') return list(value, pick)
  if (kind(value) === 'object') return el('div', { className: 'box' }, rows(value))
  if (kind(value) === 'boolean') return el('input', { type: 'checkbox', checked: value, onchange: e => set(e.target.checked) })
  if (kind(value) === 'number') return el('input', { type: 'number', step: 'any', value, oninput: e => set(e.target.valueAsNumber) })
  return pick && discord ? channelField(value, set, pick) : textField(value, set)
}

function textField(value, set) {
  const hint = el('small')
  const show = text => {
    const id = discord && text.match(/\d{17,20}/)?.[0]
    hint.textContent = id ? discord.names[id] ?? 'The bot can\'t find this ID. It may be a typo, deleted, or in a server the bot isn\'t in.' : ''
    hint.className = id && !discord.names[id] ? 'hint warn' : 'hint'
  }
  show(value)
  return el('div', { className: 'text' }, [el('input', { type: 'text', value, spellcheck: false, oninput: e => { set(e.target.value); show(e.target.value) } }), hint])
}

function channelField(value, set, pick) {
  let current = value
  const home = id => discord.servers.find(server => server.channels.some(channel => channel.id === id))
  const server = el('select', {}, [el('option', { value: '', textContent: 'Pick a server' }), ...discord.servers.map(({ id, name }) => el('option', { value: id, textContent: name }))])
  const channel = el('select')
  const hint = el('small', { className: 'hint warn' })
  const fill = () => {
    const options = (discord.servers.find(({ id }) => id === server.value)?.channels ?? []).filter(c => c.kind === pick || c.id === current)
    channel.replaceChildren(
      el('option', { value: '', textContent: 'Pick a channel' }),
      ...(current && !home(current) ? [el('option', { value: current, textContent: `Unknown channel ${current}` })] : []),
      ...[...Map.groupBy(options, c => c.category)].map(([category, group]) => el('optgroup', { label: category || 'No category' }, group.map(c => el('option', { value: c.id, textContent: `#${c.name}${c.kind === pick ? '' : ` (${c.kind})`}` }))))
    )
    channel.value = [...channel.options].some(option => option.value === current) ? current : ''
  }
  const update = () => {
    current = channel.value
    set(current)
    hint.textContent = current && !home(current) ? 'The bot can\'t find this channel. It may be deleted, or in a server the bot isn\'t in.' : ''
  }
  server.value = home(current)?.id ?? (discord.servers.length === 1 ? discord.servers[0].id : '')
  server.onchange = () => { fill(); update() }
  channel.onchange = update
  fill()
  update()
  const many = discord.servers.length > 1
  return el('div', { className: 'text' }, [el('div', { className: many ? 'pick' : '' }, many ? [server, channel] : [channel]), hint])
}

function list(items, pick) {
  // new items copy the shape of the existing ones, empty lists hold text
  const sample = kind(items[0]) === 'object' ? Object.assign({}, ...items) : items[0] ?? ''
  if (kind(sample) === 'object') items.forEach((item, i) => items[i] = { ...blank(sample), ...item })
  const box = el('div', { className: 'list' })
  const draw = () => box.replaceChildren(
    ...items.map((item, i) => el('div', { className: 'item' }, [
      field(item, next => items[i] = next, pick),
      el('button', { type: 'button', className: 'remove', textContent: '✕', title: 'Remove', onclick: () => { items.splice(i, 1); draw(); changed() } })
    ])),
    el('button', { type: 'button', className: 'add', textContent: '+ Add', onclick: () => { items.push(blank(sample)); draw(); changed() } })
  )
  draw()
  return box
}

function api(path, method = 'GET', body) {
  return fetch(path, {
    method,
    headers: { ...(password && { authorization: password }), 'content-type': 'application/json', 'x-config-version': version },
    body: body && JSON.stringify(body)
  })
}

async function loadConfig() {
  const [res, discordRes] = await Promise.all([api('/api/config'), api('/api/discord')])
  if (!res.ok) throw new Error(`Loading failed (${res.status}).`)
  version = res.headers.get('x-config-version')
  data = await res.json()
  discord = discordRes.ok ? await discordRes.json() : null
  who.textContent = `Logged in ${name ? `as ${name}` : 'with the panel password'}. You're editing config.json, saved changes apply to the bot right away.`
  await loadLicenses()
  return true
}

function showServer(body) {
  serverId = body.id
  data = body.feeds
  discord = { names: {}, servers: [{ id: body.id, name: body.name, channels: body.channels }] }
  who.textContent = `Logged in as ${name}. ${body.name}'s license ${ends(body.ends)}. Pick which of its channels get GitHub updates, saved changes apply right away.`
}

async function loadServer(id) {
  const res = await api(`/api/servers/${id}`)
  const body = await res.json()
  if (!res.ok) throw new Error(body.error)
  showServer(body)
}

async function loadServers() {
  const res = await api('/api/servers')
  const servers = await res.json()
  if (!res.ok) throw new Error(servers.error)
  serverPick.replaceChildren(...servers.map(server => el('option', { value: server.id, textContent: server.name })))
  serverPick.hidden = servers.length < 2
  if (!servers.length) {
    who.textContent = `Logged in as ${name}, but none of your servers can be set up here. You need Manage Server in a server that has the bot and a license. Use /invite to add the bot, then ask the bot owners for a key and run /license redeem.`
    return false
  }
  await loadServer(servers[0].id)
  return true
}

async function loadLicenses(made = []) {
  const res = await api('/api/licenses')
  if (!res.ok) return
  const { servers, unused } = await res.json()
  const revoke = (target, what) => el('button', {
    type: 'button',
    className: 'remove',
    textContent: 'Revoke',
    onclick: async () => {
      if (!confirm(`Revoke ${what}? It stops working right away.`)) return
      await api(`/api/licenses/${encodeURIComponent(target)}`, 'DELETE')
      loadLicenses()
    }
  })
  const entry = (text, button) => el('div', { className: 'item' }, [el('span', { className: 'entry', textContent: text }), button])
  const days = el('input', { type: 'number', min: 1, max: 3650, step: 1, placeholder: 'Days, empty for forever' })
  const count = el('input', { type: 'number', min: 1, max: 25, step: 1, value: 1, title: 'How many keys' })
  const note = el('input', { type: 'text', maxLength: 100, placeholder: 'Who it\'s for' })
  const generate = el('form', {
    className: 'inline',
    onsubmit: async e => {
      e.preventDefault()
      const res = await api('/api/licenses', 'POST', { days: days.valueAsNumber || 0, count: count.valueAsNumber || 1, note: note.value })
      const body = await res.json()
      if (!res.ok) return alert(body.error)
      loadLicenses(body.keys)
    }
  }, [days, count, note, el('button', { className: 'primary', textContent: 'Generate' })])
  const section = (name, children) => el('div', { className: 'row' }, [el('span', { className: 'key', textContent: name }), el('div', { className: 'list' }, children)])
  licenses.replaceChildren(
    el('h2', { textContent: 'Licenses' }),
    section('Servers', servers.length ? servers.map(s => entry(`${s.name ?? 'Server the bot left'} · ${s.id} · ${ends(s.ends)}`, revoke(s.id, s.name ?? s.id))) : [el('span', { className: 'entry hint', textContent: 'No servers have a license.' })]),
    section('Unused keys', unused.length ? unused.map(u => entry(`${u.key} · ${u.days ? `${u.days} day(s)` : 'forever'}${u.note ? ` · ${u.note}` : ''}`, revoke(u.key, u.key))) : [el('span', { className: 'entry hint', textContent: 'No unused keys.' })]),
    section('New keys', [generate, ...(made.length ? [el('textarea', { readOnly: true, rows: made.length, value: made.join('\n'), onfocus: e => e.target.select() })] : [])])
  )
}

async function load(quiet = false) {
  loginMessage.textContent = ''
  let shown
  try {
    const res = await api('/api/me')
    const body = await res.json()
    if (!res.ok) {
      sessionStorage.removeItem('panelPassword')
      if (!quiet) loginMessage.textContent = body.error
      return
    }
    owner = body.owner
    name = body.name
    shown = await (owner ? loadConfig() : loadServers())
  } catch (err) {
    loginMessage.textContent = err.message
    return
  }
  if (password) sessionStorage.setItem('panelPassword', password)
  login.hidden = loginMessage.hidden = hero.hidden = true
  logoutButton.hidden = false
  licenses.hidden = !owner
  fields.hidden = bar.hidden = !shown
  if (shown) fields.replaceChildren(...rows(data))
}

async function logout(text = '') {
  await api('/auth/logout', 'POST').catch(() => {})
  sessionStorage.removeItem('panelPassword')
  password = null
  unsaved = false
  login.hidden = loginMessage.hidden = hero.hidden = false
  fields.hidden = bar.hidden = licenses.hidden = serverPick.hidden = logoutButton.hidden = true
  loginMessage.textContent = text
  who.textContent = intro
  document.getElementById('password').value = ''
  say('')
}

document.getElementById('passwordLogin').onsubmit = e => {
  e.preventDefault()
  password = document.getElementById('password').value
  load()
}

fields.oninput = changed

serverPick.onchange = async () => {
  if (unsaved && !confirm('You have unsaved changes. Switch servers anyway?')) {
    serverPick.value = serverId
    return
  }
  try {
    await loadServer(serverPick.value)
    unsaved = false
    say('')
    fields.replaceChildren(...rows(data))
  } catch (err) {
    say(err.message, 'bad')
  }
}

logoutButton.onclick = () => {
  if (!unsaved || confirm('You have unsaved changes. Log out anyway?')) logout()
}

document.getElementById('save').onclick = async () => {
  say('Saving...')
  try {
    const res = await api(owner ? '/api/config' : `/api/servers/${serverId}`, 'POST', data)
    const body = await res.json()
    if (res.status === 401) return logout(body.error)
    if (!res.ok) return say(body.error, 'bad')
    unsaved = false
    if (owner) version = res.headers.get('x-config-version')
    else {
      showServer(body)
      fields.replaceChildren(...rows(data))
    }
    say('Saved, the bot is using it now.', 'good')
  } catch (err) {
    say(`Couldn't save: ${err.message}`, 'bad')
  }
}

addEventListener('beforeunload', e => {
  if (unsaved) e.preventDefault()
})

const loginError = new URLSearchParams(location.search).get('error')
history.replaceState(null, '', '/')
load(true).then(() => {
  if (loginError && !login.hidden) loginMessage.textContent = loginError
})
