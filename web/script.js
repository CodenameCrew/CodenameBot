const login = document.getElementById('login')
const hero = document.getElementById('hero')
const loginMessage = document.getElementById('loginMessage')
const who = document.getElementById('who')
const logoutButton = document.getElementById('logout')
const serverPick = document.getElementById('serverPick')
const licenses = document.getElementById('licenses')
const tracked = document.getElementById('tracked')
const todo = document.getElementById('todo')
const repoNames = document.getElementById('repoNames')
const fields = document.getElementById('fields')
const bar = document.getElementById('bar')
const message = document.getElementById('message')
const install = document.getElementById('install')
const setup = document.getElementById('setup')
const notice = document.getElementById('notice')
const intro = who.textContent
let password = sessionStorage.getItem('panelPassword')
let data
let discord = null
let owner = false
let admin = false
let canConfig = false
let home = null
let homeId = ''
let homeIcon = null
let name = null
let serverId = ''
let servers = []
let account = {}
let server = null
let joining = ''
let joinTimer = null
const showAll = new Set()
let todoInfo = null
let trackedTimer = null
const openChannels = new Set()
let version = ''
let unsaved = false

const kind = value => Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value

const updates = { commits: 'Commits', pulls: 'Pull requests', issues: 'Issues', comments: 'Comments', releases: 'Releases', branches: 'Branches and tags', actions: 'Workflow runs', stars: 'Stars and forks', other: 'Wiki and collaborators' }

const tips = {
  __proto__: null,
  repos: 'GitHub links, owners or owner/repo names to watch. An owner watches every repo they have.',
  excludedRepos: 'owner/repo names to skip, even when their owner is watched.',
  officialRepos: 'Repos whose pull requests count as official. They go to the Engine PR forum, and don\'t count as forks.',
  tracked: 'Workflows shown under each commit with their pass or fail status. These don\'t get their own run messages.',
  name: 'The exact workflow name, as it shows on GitHub Actions.',
  emoji: 'Shown next to the workflow name. For a custom emoji use the full code, like <:windows:123>.',
  pollSeconds: 'Seconds between GitHub checks. Keep it at 2 or more. A change applies after the current check.',
  allowedRoles: 'Role IDs that can use the bot\'s slash commands.',
  admins: 'Discord user IDs that can change every bot setting, here (log in with Discord) and with the slash commands. Only the owners can make license keys.',
  channels: 'Where updates are posted. Add a channel, add repos to it and tick what you want from each one.',
  diffs: 'Show small code changes right in commits and pull requests, and a button to read the big ones. Pick public to leave private repos out.',
  support: 'Where support tickets from /support go.',
  'support.channel': 'A forum where each ticket gets its own post. Leave it empty to turn tickets off.',
  forums: 'Forum channels where threads are made for pull requests and issues.',
  'forums.*': key => ({ 'Engine PR': 'Threads for pull requests on official repos.', 'Library-Fork PR': 'Threads for pull requests on forks.', Issues: 'Threads for issues.' })[key] ?? 'Threads of this type.',
  channel: 'The forum channel.',
  tags: 'Forum tag IDs set on a thread when it closes. /setup forums fills these in.',
  'tags.*': key => ({ 'Accepted/Merged': 'Forum tag ID set when the pull request is merged.', Rejected: 'Forum tag ID set when the pull request is closed without merging.', Closed: 'Forum tag ID set when the issue is closed.' })[key] ?? `Forum tag ID for "${key}".`,
  labels: 'Forum tag IDs that match GitHub labels. /setup forums fills these in.',
  'labels.*': key => `Forum tag ID used for the GitHub label "${key}".`,
  bugSync: 'Mirrors bug report threads between two forums. Both have to be set for it to run.',
  publicForum: 'The public server\'s bug report forum.',
  devForum: 'The dev server\'s bug report forum.',
  ignoreBots: 'Hide updates from bots like dependabot and github-actions.',
  ignoreUsers: 'GitHub usernames whose updates are hidden.',
  skipWords: 'Commits with any of these words in their message aren\'t posted, like [skip ci].',
  ignoreLabels: 'Issues and pull requests with any of these labels aren\'t posted.',
  releasePing: 'Role pinged when a release comes out.',
  digest: 'A summary posted every day or week, with pull requests waiting for review and ones that went quiet. People who linked GitHub with /link get pinged.',
  every: 'How often the digest is posted.',
  'digest.channel': 'Channel the digest is posted in.',
  previews: 'Turn GitHub links posted in chat into cards. Discord\'s own embed gets hidden if the bot has Manage Messages. Private repos only show in servers that watch them.'
}

const serverTips = {
  __proto__: tips,
  token: 'A GitHub token that can read your repos, if you don\'t use the GitHub App. Paste one to set or replace it, leave it empty to keep the saved one. It\'s never shown again.',
  repos: 'Links to your repos, or owner/repo, up to 5. Type an owner to pick from their repos. The GitHub App or token has to be able to see them. Updates start from when you add a repo.',
  threads: 'Forums where a thread is made for each pull request or issue, closed when it is.',
  'threads.*': key => `Forum for ${key.toLowerCase()} threads. Leave it empty for none.`,
  builds: 'Workflow names shown under each commit with their pass or fail status. These don\'t get their own run messages.'
}

const pickers = {
  __proto__: null,
  token: 'secret',
  repos: 'owner',
  excludedRepos: 'repo',
  officialRepos: 'repo',
  diffs: ['', 'public', 'all'],
  'todo.channel': 'text',
  'todo.repo': 'todoRepo',
  'todo.directors': 'role',
  'threads.*': 'forum',
  'digest.channel': 'text',
  'digest.every': ['', 'daily', 'weekly'],
  releasePing: 'role',
  channel: 'forum',
  publicForum: 'forum',
  devForum: 'forum'
}

const todoTips = {
  __proto__: null,
  on: 'Turns the todo list on in this server. Also works with /todo setup.',
  channel: 'Channel the list is posted in.',
  repo: 'Optional link of a repo. People can claim its issues and pull requests, they\'re done once they\'re closed on GitHub.',
  directors: 'Roles that can give tasks to others and set reminders for them. People with Manage Server always can.'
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

function shorten(text) {
  if (!/^\s*(git@github\.com:|(https?:\/\/)?(www\.)?github\.com\/)/i.test(text)) return text
  const path = text.trim().replace(/^(git@github\.com:|(https?:\/\/)?(www\.)?github\.com\/)/i, '').split(/[?#]/)[0].replace(/^orgs\/([^/]+).*$/i, '$1')
  return path.split('/').filter(Boolean).slice(0, 2).join('/').replace(/\.git$/i, '') || text
}

const tokenLink = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({ name: 'Codename Bot', description: 'Lets the Codename Engine Discord bot read your repos', expires_in: 366, contents: 'read', issues: 'read', pull_requests: 'read', actions: 'read' })}`
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase()

function ago(time) {
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000))
  const [count, unit] = seconds < 60 ? [seconds, 'second'] : seconds < 3600 ? [Math.round(seconds / 60), 'minute'] : seconds < 86400 ? [Math.round(seconds / 3600), 'hour'] : [Math.round(seconds / 86400), 'day']
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`
}

function badge(text, icon) {
  return icon ? el('img', { className: 'icon', src: icon, alt: '' }) : el('span', { className: 'icon', textContent: text.split(/\s+/).map(word => word[0]).join('').slice(0, 3) })
}

const ends = time => time === null ? 'never runs out' : `${time > Date.now() ? 'runs out' : 'ran out'} on ${new Date(time).toLocaleDateString(undefined, { dateStyle: 'medium' })}`

function blank(value) {
  if (kind(value) === 'array') return []
  if (kind(value) === 'object') return Object.fromEntries(Object.keys(value).map(key => [key, blank(value[key])]))
  return { string: '', number: 0, boolean: false }[kind(value)]
}

function rows(obj, parent = '', info = discord) {
  return Object.entries(obj).filter(([key]) => parent || key !== 'branches').map(([key, value]) => {
    const isChannels = !parent && key === 'channels'
    const group = kind(value) === 'object'
    const name = el(group ? 'summary' : 'span', { className: group ? '' : 'key', textContent: key })
    const text = lookup(parent === 'todo' ? todoTips : serverId ? serverTips : tips, parent, key)
    if (text) name.dataset.tip = text
    if (group) return el('details', { open: true }, [name, ...(isChannels ? [channelEditor(value)] : rows(value, key, info))])
    return el(kind(value) === 'array' ? 'div' : 'label', { className: 'row' }, [name, field(value, next => obj[key] = next, lookup(pickers, parent, key), info)])
  })
}

function field(value, set, pick, info = discord) {
  if (kind(value) === 'array') return list(value, pick, info)
  if (kind(value) === 'object') return el('div', { className: 'box' }, rows(value))
  if (kind(value) === 'boolean') return el('input', { type: 'checkbox', checked: value, onchange: e => set(e.target.checked) })
  if (kind(value) === 'number') return el('input', { type: 'number', step: 'any', value, oninput: e => set(e.target.valueAsNumber) })
  if (pick === 'secret') return el('input', { type: 'password', value, autocomplete: 'off', placeholder: 'Paste a token to set or replace it', oninput: e => set(e.target.value) })
  if (Array.isArray(pick)) {
    const choice = el('select', { onchange: e => set(e.target.value) }, pick.map(option => el('option', { value: option, textContent: option || 'Off' })))
    choice.value = value
    return choice
  }
  if (['repo', 'owner', 'todoRepo'].includes(pick)) return repoField(value, set, pick)
  return pick && info ? channelField(value, set, pick, info) : textField(value, set)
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

function repoField(value, set, pick) {
  const owners = pick === 'owner' && !serverId
  const path = pick === 'todoRepo' ? `/api/servers/${serverId || homeId}/todo/check` : serverId ? `/api/servers/${serverId}/check` : '/api/check'
  const hint = el('small', { className: 'hint' })
  let timer
  let turn = 0
  const show = (text, tone = '') => {
    hint.textContent = text
    hint.className = `hint ${tone}`
  }
  const openList = () => {
    try {
      input.showPicker()
    } catch {}
  }
  const check = async () => {
    const mine = ++turn
    const typed = input.value.trim()
    if (!typed) return show('')
    if (pick !== 'owner' && !typed.includes('/')) return show('Paste a repo link or use owner/repo.', 'bad')
    show('Checking...')
    try {
      const res = await api(path, 'POST', { name: typed, token: data.token ?? '' })
      const body = await res.json()
      if (mine !== turn) return
      show(body.text ?? body.error, body.ok ? 'good' : body.repos?.length ? 'warn' : 'bad')
      if (body.repos) suggestRepos(body.repos)
      if (!body.ok && body.repos?.length && document.activeElement === input) openList()
    } catch {
      if (mine === turn) show('Couldn\'t check it, try again in a bit.', 'bad')
    }
  }
  const input = el('input', {
    type: 'text',
    value,
    spellcheck: false,
    placeholder: owners ? 'Paste a link, or type owner or owner/repo' : pick === 'owner' ? 'Paste a link, or type an owner to see their repos' : 'Paste a link, or type owner/repo',
    oninput: () => {
      const short = shorten(input.value)
      if (short !== input.value) input.value = short
      set(short.trim())
      clearTimeout(timer)
      timer = setTimeout(() => check().then(() => fields.querySelector('.channels')?.redraw()), 500)
    }
  })
  input.setAttribute('list', 'repoNames')
  if (value) check()
  return el('div', { className: 'text' }, [input, hint])
}

function suggestRepos(names) {
  const known = [...repoNames.options].map(option => option.value)
  repoNames.append(...names.filter(name => !known.includes(name)).map(value => el('option', { value })))
}

const everything = () => Object.keys(updates)
const byCategory = channels => [...Map.groupBy(channels, channel => channel.category)].map(([category, group]) => el('optgroup', { label: category || 'No category' }, group.map(channel => el('option', { value: channel.id, textContent: `#${channel.name}` }))))

function repoChoices(channels) {
  const used = Object.values(channels).flatMap(Object.keys)
  const names = [...(data.repos ?? []), ...used, ...(serverId ? [] : [...repoNames.options].map(option => option.value))].filter(name => name && !name.startsWith('*') && (!serverId || name.includes('/')))
  return ['*', ...(serverId ? [] : ['*forks']), ...new Map(names.map(name => [name.toLowerCase(), name])).values()]
}

const repoLabel = name => name === '*' ? 'All repos' : name === '*forks' ? 'All forks' : name

function channelEditor(channels) {
  const box = el('div', { className: 'channels' })
  const many = discord?.servers.length > 1
  const find = id => {
    for (const server of discord?.servers ?? []) {
      const channel = server.channels.find(item => item.id === id)
      if (channel) return { server, channel }
    }
  }
  const repoRow = (id, name) => {
    const redraw = () => { draw(); changed() }
    return el('div', { className: 'repo-row' }, [
      el('div', { className: 'repo-name' }, [el('span', { textContent: repoLabel(name) }), el('button', { type: 'button', className: 'remove', textContent: '✕', title: 'Remove', onclick: () => { delete channels[id][name]; redraw() } })]),
      el('div', { className: 'checks' }, Object.entries(updates).map(([key, text]) => el('label', {}, [
        el('input', { type: 'checkbox', checked: channels[id][name].includes(key), onchange: e => { channels[id][name] = everything().filter(item => item === key ? e.target.checked : channels[id][name].includes(item)) } }),
        text
      ])))
    ])
  }
  const channelBox = id => {
    const found = find(id)
    const names = Object.keys(channels[id])
    const add = el('select', { onchange: e => { channels[id][e.target.value] = everything(); draw(); changed() } }, [el('option', { value: '', textContent: '+ Add a repo to this channel' }), ...repoChoices(channels).filter(name => !names.some(used => sameName(used, name))).map(name => el('option', { value: name, textContent: repoLabel(name) }))])
    return el('details', { open: openChannels.has(id), ontoggle: e => e.target.open ? openChannels.add(id) : openChannels.delete(id) }, [
      el('summary', {}, [
        el('span', { className: 'channel-name', textContent: found ? `#${found.channel.name}` : 'Unknown channel' }),
        el('small', { className: found ? 'hint' : 'hint warn', textContent: found ? [many && found.server.name, names.map(repoLabel).join(', ') || 'no repos yet'].filter(Boolean).join(' · ') : `${id}. It may be deleted, or in a server the bot isn't in.` }),
        el('button', { type: 'button', className: 'remove', textContent: '✕', title: 'Remove', onclick: e => { e.preventDefault(); delete channels[id]; draw(); changed() } })
      ]),
      ...names.map(name => repoRow(id, name)),
      ...(names.length > 1 ? [el('small', { className: 'hint', textContent: 'A repo with its own ticks here only uses those, not the ones from All repos, All forks or its owner.' })] : []),
      add
    ])
  }
  const adder = () => {
    const pickServer = el('select', {}, [el('option', { value: '', textContent: 'Pick a server' }), ...(discord?.servers ?? []).map(({ id, name }) => el('option', { value: id, textContent: name }))])
    const pickChannel = el('select')
    const fill = () => {
      const options = (discord?.servers.find(({ id }) => id === pickServer.value)?.channels ?? []).filter(channel => channel.kind === 'text' && !channels[channel.id])
      pickChannel.replaceChildren(el('option', { value: '', textContent: '+ Add a channel' }), ...byCategory(options))
    }
    pickServer.oninput = pickChannel.oninput = e => e.stopPropagation()
    pickServer.onchange = fill
    pickChannel.onchange = () => {
      channels[pickChannel.value] = { '*': everything() }
      openChannels.add(pickChannel.value)
      draw()
      changed()
    }
    if (!many) pickServer.value = discord?.servers[0]?.id ?? ''
    fill()
    return el('div', { className: many ? 'pick' : '' }, many ? [pickServer, pickChannel] : [pickChannel])
  }
  const draw = () => box.replaceChildren(...Object.keys(channels).map(channelBox), adder())
  box.redraw = draw
  draw()
  return box
}

function channelField(value, set, pick, info) {
  let current = value
  const home = id => info.servers.find(server => server.channels.some(channel => channel.id === id))
  const server = el('select', {}, [el('option', { value: '', textContent: 'Pick a server' }), ...info.servers.map(({ id, name }) => el('option', { value: id, textContent: name }))])
  const channel = el('select')
  const hint = el('small', { className: 'hint warn' })
  const fill = () => {
    const options = (info.servers.find(({ id }) => id === server.value)?.channels ?? []).filter(c => c.kind === pick || c.id === current)
    channel.replaceChildren(
      el('option', { value: '', textContent: pick === 'role' ? 'No role' : 'Pick a channel' }),
      ...(current && !home(current) ? [el('option', { value: current, textContent: `Unknown ${pick === 'role' ? 'role' : 'channel'} ${current}` })] : []),
      ...[...Map.groupBy(options, c => c.category)].map(([category, group]) => el('optgroup', { label: category || 'No category' }, group.map(c => el('option', { value: c.id, textContent: `${c.kind === 'role' ? '@' : '#'}${c.name}${c.kind === pick ? '' : ` (${c.kind})`}` }))))
    )
    channel.value = [...channel.options].some(option => option.value === current) ? current : ''
  }
  const update = () => {
    current = channel.value
    set(current)
    hint.textContent = current && !home(current) ? `The bot can't find this ${pick === 'role' ? 'role' : 'channel'}. It may be deleted, or in a server the bot isn't in.` : ''
  }
  server.value = home(current)?.id ?? (info.servers.length === 1 ? info.servers[0].id : '')
  server.onchange = () => { fill(); update() }
  channel.onchange = update
  fill()
  update()
  const many = info.servers.length > 1
  return el('div', { className: 'text' }, [el('div', { className: many ? 'pick' : '' }, many ? [server, channel] : [channel]), hint])
}

function list(items, pick, info) {
  // new items copy the shape of the existing ones, empty lists hold text
  const sample = kind(items[0]) === 'object' ? Object.assign({}, ...items) : items[0] ?? ''
  if (kind(sample) === 'object') items.forEach((item, i) => items[i] = { ...blank(sample), ...item })
  const box = el('div', { className: 'list' })
  const draw = () => box.replaceChildren(
    ...items.map((item, i) => el('div', { className: 'item' }, [
      field(item, next => items[i] = next, pick, info),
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

const loggedIn = () => name ? `Logged in as ${name}` : 'Logged in with the panel password'

async function loadConfig() {
  const [res, discordRes] = await Promise.all([api('/api/config'), api('/api/discord')])
  if (!res.ok) throw new Error(`Loading failed (${res.status}).`)
  serverId = ''
  server = null
  install.hidden = true
  version = res.headers.get('x-config-version')
  data = await res.json()
  discord = discordRes.ok ? await discordRes.json() : null
  who.textContent = `${loggedIn()}. You're editing config.json, saved changes apply to the bot right away.${admin ? '' : ' Only bot admins can change admins and allowedRoles.'}`
  if (owner) await loadLicenses()
  return true
}

function showServer(body) {
  serverId = body.id
  server = body
  data = body.feeds
  discord = { names: {}, servers: [{ id: body.id, name: body.name, channels: body.channels }] }
  const broken = Object.entries(body.problems).map(([repo, text]) => ` Problem with ${repo}: ${text}`).join('')
  const github = body.installed ? `The GitHub App is installed on @${body.login}.` : body.login ? `Its GitHub token is from @${body.login}.` : 'It isn\'t connected to GitHub yet.'
  who.textContent = `${loggedIn()}. ${body.name}'s license ${ends(body.ends)}. ${github}${broken} ${ready() ? 'Pick your repos and which channels get their updates, saved changes apply right away.' : 'Follow the steps below to finish setting it up.'}`
  install.hidden = !body.canInstall || !body.connected
}

const watches = () => data.repos.length > 0
const posts = () => Object.keys(data.channels).length > 0 || Object.values(data.threads).some(Boolean)
const ready = () => server.connected && watches() && posts()
const simple = () => !!server && !server.connected && !watches() && !posts() && !showAll.has(serverId)

function openUnlicensed({ id, name, ends: ended }) {
  serverId = id
  server = data = discord = null
  install.hidden = true
  who.textContent = `${loggedIn()}. ${name} ${ended ? `had a license, it ${ends(ended)}` : 'doesn\'t have a license yet'}. Follow the steps below to get it running.`
  return true
}

function openNothing() {
  serverId = ''
  server = data = discord = null
  install.hidden = true
  who.textContent = `${loggedIn()}. Follow these steps and the bot starts posting your GitHub updates.`
  return true
}

async function loadServer(id) {
  const known = servers.find(item => item.id === id)
  if (known && !known.licensed) return openUnlicensed(known)
  const res = await api(`/api/servers/${id}`)
  const body = await res.json()
  if (!res.ok) throw new Error(body.error)
  showServer(body)
  return true
}

const hintLine = () => {
  const hint = el('small', { className: 'hint' })
  const tell = (text, tone = '') => {
    hint.textContent = text
    hint.className = `hint ${tone}`
  }
  return { hint, tell }
}

function stepForm(inputs, button, work, className = 'inline') {
  const { hint, tell } = hintLine()
  const submit = el('button', { className: 'primary', textContent: button })
  return el('form', {
    onsubmit: async e => {
      e.preventDefault()
      submit.disabled = true
      tell('One moment...')
      try {
        await work()
      } catch (err) {
        tell(err.message, 'bad')
      }
      submit.disabled = false
    }
  }, [el('div', { className }, [...inputs, submit]), hint])
}

async function loadAccount() {
  const res = await api('/api/me')
  if (res.ok) account = await res.json()
}

async function claim(key, id) {
  const res = await api('/api/claim', 'POST', { key, server: id })
  if (!res.ok) throw new Error((await res.json()).error)
  await Promise.all([loadAccount(), loadServers()])
  if (id) await loadServer(id)
  tellTop('')
  draw()
}

async function saveServer(changes) {
  const res = await api(`/api/servers/${serverId}`, 'POST', { ...data, ...changes })
  const body = await res.json()
  if (!res.ok) throw new Error(body.error)
  await saveTodo()
  showServer(body)
  unsaved = false
  say('')
  tellTop('')
  draw()
}

function inviteStep(current) {
  const text = current ? `The bot is in ${current.name}.` : joining ? 'The bot is joining your server, hang on...' : 'Pick a server you manage on Discord, then you get sent right back here. Nothing can be set up before the bot is in a server.'
  const again = current && account.discord && !current.licensed
  return [
    el('p', { textContent: text }),
    ...(current ? [] : [el('a', { className: 'button primary big', href: '/invite' }, [el('img', { src: 'img/discord.svg', alt: '' }), 'Add the bot to your server'])]),
    ...(again ? [el('p', {}, [el('a', { href: '/invite', textContent: 'Wrong server? Add it to another one' })])] : [])
  ]
}

function licenseStep(current) {
  if (current?.licensed) return [el('p', { textContent: `${current.name}'s license ${ends(current.ends)}.` })]
  if (account.license) {
    const { key, days } = account.license
    const lasts = days ? `lasts ${days} day${days === 1 ? '' : 's'}` : 'never runs out'
    if (!current) return [el('p', { textContent: `It's yours! Your license ${lasts}. Add the bot to your server to use it.` })]
    return [
      el('p', { textContent: `Your license ${lasts}. It stays with the server you use it in, so make sure it's the right one.` }),
      stepForm([], `Use it in ${current.name}`, () => claim(key, current.id))
    ]
  }
  if (!account.canClaim) return [el('p', { textContent: 'You already used your license in another server. It\'s one per person for now.' })]
  const input = el('input', { type: 'text', required: true, spellcheck: false, autocomplete: 'off', placeholder: 'XXXXX-XXXXX-XXXXX-XXXXX', ariaLabel: 'License key' })
  return [
    el('p', { textContent: current ? `Paste your key to use it in ${current.name}. It stays with that server, and it's one per person for now.` : 'Got a key? Claim it now so nobody else can take it. It\'s one per person for now.' }),
    stepForm([input], 'Claim', () => claim(input.value, current?.id ?? ''))
  ]
}

function githubStep() {
  if (server.connected) return [el('p', { textContent: `Connected to @${server.login}.` })]
  const input = el('input', { type: 'password', required: true, autocomplete: 'off', placeholder: 'Paste a GitHub token', ariaLabel: 'GitHub token' })
  const { hint, tell } = hintLine()
  const app = server.canInstall ? [
    el('p', { textContent: 'Install the GitHub App and pick which repos the bot can see. You get sent back here after.' }),
    el('button', { type: 'button', className: 'primary big', textContent: 'Install the GitHub App', onclick: () => openInstall().catch(err => tell(err.message, 'bad')) }),
    hint
  ] : []
  return [
    ...app,
    el('p', {}, [app.length ? 'Or use a token instead. ' : 'The bot needs a token to read your repos. ', el('a', { href: tokenLink, target: '_blank', rel: 'noopener', textContent: 'Make one on GitHub' }), ', pick your repos there, then paste it here. The link already has the right permissions, all read only.']),
    stepForm([input], 'Connect', () => saveServer({ token: input.value }))
  ]
}

function postStep() {
  let repo = ''
  const { hint, tell } = hintLine()
  const channel = el('select', { required: true, onchange: () => tell(server.blocked.includes(channel.value) ? 'The bot can\'t post there yet. Give it View Channel and Send Messages in that channel.' : '', 'warn') }, [el('option', { value: '', textContent: 'Pick a channel' }), ...byCategory(discord.servers[0].channels.filter(item => item.kind === 'text'))])
  const label = (text, field) => el('div', { className: 'step-field' }, [el('span', { textContent: text }), field])
  return [
    el('p', { textContent: watches() ? `Watching ${data.repos.join(', ')}. Pick where the updates go.` : 'Pick a repo and where its updates go. You can add more and choose what gets posted after.' }),
    stepForm([
      ...(watches() ? [] : [label('Repo', repoField('', value => repo = value, 'owner'))]),
      ...(posts() ? [] : [label('Channel', el('div', { className: 'text' }, [channel, hint]))])
    ], 'Start posting', async () => {
      if (!watches() && !repo) throw new Error('Pick a repo first.')
      const names = repo || data.repos.join(', ')
      const where = channel.selectedOptions[0].textContent
      const added = channel.value
      await saveServer({ repos: repo ? [...data.repos, repo] : data.repos, channels: added ? { ...data.channels, [added]: { '*': everything() } } : data.channels })
      tellTop(`All set! New updates from ${names} get posted${added ? ` in ${where}` : ''} from now on. Everything below is optional.`)
    }, 'step-fields')
  ]
}

function drawSetup() {
  const current = servers.find(item => item.id === serverId)
  const nothing = !serverId && !canConfig
  setup.hidden = !nothing && (!current || (!!server && ready()))
  if (setup.hidden) return
  const licensedNow = !!current?.licensed
  const steps = [
    ['Add the bot to your server', current ? 'done' : 'now', () => inviteStep(current)],
    ['Claim your license', licensedNow ? 'done' : 'now', () => licenseStep(current)],
    ['Connect GitHub', !licensedNow ? 'later' : server.connected ? 'done' : 'now', githubStep],
    ['Pick a repo and a channel', !licensedNow || !server.connected ? 'later' : 'now', postStep]
  ]
  setup.replaceChildren(
    el('h2', { textContent: current ? `Set up ${current.name}` : 'Set up the bot' }),
    el('ol', { className: 'steps' }, steps.map(([title, state, content], i) => el('li', { className: `step ${state}` }, [
      el('span', { className: 'step-number', textContent: i + 1 }),
      el('div', { className: 'step-body' }, [el('h3', { textContent: title }), ...(state === 'later' ? [] : content())])
    ]))),
    ...(simple() ? [el('button', { type: 'button', className: 'add', textContent: 'Show every setting', onclick: () => { showAll.add(serverId); draw() } })] : [])
  )
}

function draw() {
  tracked.hidden = todo.hidden = true
  clearInterval(trackedTimer)
  licenses.hidden = !owner || !!serverId
  fields.hidden = bar.hidden = !data || simple()
  drawPicker()
  drawSetup()
  watchJoin()
  if (!data) return
  if (!simple()) drawFields()
  loadTodo()
}

function tellTop(text, tone = 'good') {
  notice.textContent = text
  notice.className = tone
  notice.hidden = !text
}

function watchJoin() {
  clearInterval(joinTimer)
  const seen = servers.some(item => item.id === joining)
  if (seen || homeId === joining) joining = ''
  if (!account.discord || (!joining && (servers.length || canConfig))) return
  let tries = 0
  joinTimer = setInterval(async () => {
    if (document.hidden || unsaved) return
    if (joining && ++tries > 20) {
      joining = ''
      return draw()
    }
    try {
      await loadServers()
      const found = servers.find(item => item.id === joining) ?? (serverId || canConfig ? null : servers[0])
      if (!found) return
      clearInterval(joinTimer)
      await loadServer(found.id)
      tellTop(`The bot joined ${found.name}!`)
      draw()
    } catch {}
  }, 3000)
}

function drawFields() {
  licenses.hidden = !owner || !!serverId
  fields.replaceChildren(...rows(data))
  loadRepoNames()
  loadTracked()
}

async function loadRepoNames() {
  const from = serverId
  repoNames.replaceChildren()
  const res = await api(from ? `/api/servers/${from}/repos` : '/api/repos').catch(() => null)
  if (!res?.ok || from !== serverId) return
  suggestRepos(await res.json())
  fields.querySelector('.channels')?.redraw()
}

const branchKey = name => Object.keys(data.branches).find(key => sameName(key, name))
const branchesOf = name => data.branches[branchKey(name) ?? '*'] ?? []

function branchPicker(repo) {
  const box = el('div', { className: 'checks', hidden: true })
  const button = el('button', { type: 'button', className: 'add', onclick: () => box.hidden = !box.hidden })
  const draw = () => {
    const picked = branchesOf(repo.name)
    const set = names => {
      delete data.branches[branchKey(repo.name)]
      if (names.length || data.branches['*']) data.branches[repo.name] = names
      draw()
      changed()
    }
    button.textContent = picked.length ? `Only ${picked.join(', ')}` : 'All branches'
    box.replaceChildren(
      el('label', {}, [el('input', { type: 'checkbox', checked: !picked.length, onchange: () => set([]) }), 'All branches']),
      ...[...new Set([...repo.branches, ...picked])].map(branch => el('label', {}, [el('input', { type: 'checkbox', checked: picked.includes(branch), onchange: e => set(e.target.checked ? [...picked, branch] : picked.filter(item => item !== branch)) }), branch]))
    )
  }
  draw()
  return [button, box]
}

async function loadTracked() {
  clearInterval(trackedTimer)
  const from = serverId
  const get = async () => {
    const res = await api(from ? `/api/servers/${from}/tracked` : '/api/tracked').catch(() => null)
    return res?.ok && from === serverId ? res.json() : null
  }
  const status = repo => repo.problem ? ['bad', `Problem: ${repo.problem}`] : repo.seen ? [Date.now() - repo.seen < 300000 ? 'good' : 'warn', `Tracked ${ago(repo.seen)}`] : ['warn', 'Waiting for the first check']
  let nodes = {}
  const draw = repos => {
    nodes = {}
    tracked.replaceChildren(
      el('h2', { textContent: `Tracked repos (${repos.length})` }),
      ...(repos.length ? [] : [el('span', { className: 'entry hint', textContent: 'Nothing is tracked yet. Add a repo below and save.' })]),
      el('div', { className: 'repos' }, repos.map(repo => {
        const dot = el('span')
        const text = el('small')
        nodes[`${repo.server} ${repo.name}`] = { dot, text, branches: repo.branches.length }
        return el('div', { className: 'tracked' }, [
          dot,
          el('div', { className: 'tracked-name' }, [el('a', { href: `https://github.com/${repo.name}`, target: '_blank', rel: 'noopener', textContent: repo.name }), ...(repo.server ? [` · ${repo.server}`] : []), text]),
          ...(repo.server ? [] : branchPicker(repo))
        ])
      }))
    )
  }
  const update = repos => {
    for (const repo of repos) {
      const { dot, text } = nodes[`${repo.server} ${repo.name}`]
      const [tone, words] = status(repo)
      dot.className = `dot ${tone}`
      text.textContent = words
      text.className = `hint ${tone === 'good' ? '' : tone}`
    }
  }
  const first = await get()
  if (from !== serverId) return
  tracked.hidden = !first
  if (!first) return
  draw(first)
  update(first)
  clearInterval(trackedTimer)
  trackedTimer = setInterval(async () => {
    if (document.hidden || tracked.hidden) return
    const repos = await get()
    if (!repos) return
    if (repos.length !== Object.keys(nodes).length || repos.some(repo => nodes[`${repo.server} ${repo.name}`]?.branches !== repo.branches.length)) draw(repos)
    update(repos)
  }, 10000)
}

function drawTodo() {
  const info = { names: {}, servers: [{ id: '', name: todoInfo.name, channels: todoInfo.channels }] }
  const show = () => todo.classList.toggle('off', !todoInfo.todo.on)
  todo.replaceChildren(el('h2', { textContent: 'Todo list' }), el('p', { className: 'hint', textContent: `Tasks, GitHub issues and reminders for ${todoInfo.name}. People use it with /todo and the buttons under the list.` }), ...rows(todoInfo.todo, 'todo', info))
  todo.onchange = show
  show()
}

async function loadTodo() {
  const from = serverId
  todoInfo = null
  const res = await api(`/api/servers/${from || homeId}/todo`).catch(() => null)
  if (!res?.ok || from !== serverId) return
  const info = await res.json()
  if (from !== serverId || (simple() && !info.todo.on)) return
  todoInfo = info
  drawTodo()
  todo.hidden = bar.hidden = false
}

async function saveTodo() {
  if (!todoInfo) return
  const res = await api(`/api/servers/${serverId || homeId}/todo`, 'POST', todoInfo.todo)
  const body = await res.json()
  if (!res.ok) throw new Error(`Todo list: ${body.error}`)
  todoInfo = body
  drawTodo()
}

function drawPicker() {
  const options = [...(canConfig ? [{ id: '', name: home ?? 'All bot settings', icon: homeIcon, note: home ? 'all bot settings' : '' }] : []), ...servers.map(item => ({ ...item, note: item.licensed ? '' : 'no license' }))]
  serverPick.hidden = options.length < (account.discord ? 1 : 2)
  if (serverPick.hidden) return
  const inside = ({ name, icon, note }) => [badge(name, icon), el('span', { className: 'pick-name', textContent: name }), ...(note ? [el('small', { className: 'hint', textContent: note })] : [])]
  const current = options.find(option => option.id === serverId) ?? options[0]
  const menu = el('div', { className: 'menu', hidden: true, role: 'listbox' }, options.map(option => el('button', { type: 'button', role: 'option', ariaSelected: String(option === current), onclick: () => pickServer(option.id) }, inside(option))))
  if (account.discord) menu.append(el('a', { className: 'menu-add', href: '/invite', textContent: '+ Add the bot to another server' }))
  const button = el('button', { type: 'button', className: 'pick-button', ariaHasPopup: 'listbox', ariaExpanded: 'false', onclick: () => toggle(menu.hidden) }, inside(current))
  const toggle = open => {
    menu.hidden = !open
    button.ariaExpanded = String(open)
    if (open) menu.querySelector('[aria-selected=true]').focus()
  }
  serverPick.onkeydown = e => {
    if (e.key === 'Escape' && !menu.hidden) {
      toggle(false)
      button.focus()
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    if (menu.hidden) return toggle(true)
    const items = [...menu.children]
    items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus()
  }
  serverPick.onfocusout = e => {
    if (e.relatedTarget && !serverPick.contains(e.relatedTarget)) toggle(false)
  }
  document.onpointerdown = e => {
    if (!serverPick.contains(e.target)) toggle(false)
  }
  serverPick.replaceChildren(button, menu)
}

async function pickServer(id) {
  if (id === serverId || (unsaved && !confirm('You have unsaved changes. Switch servers anyway?'))) return drawPicker()
  try {
    await (id ? loadServer(id) : loadConfig())
    unsaved = false
    say('')
    tellTop('')
    draw()
  } catch (err) {
    say(err.message, 'bad')
    drawPicker()
  }
}

async function loadServers() {
  const res = await api('/api/servers')
  const body = await res.json()
  if (!res.ok && !canConfig) throw new Error(body.error)
  servers = res.ok ? body : []
}

async function loadLicenses(made = []) {
  const res = await api('/api/licenses')
  if (!res.ok) return
  const { servers, unused, names } = await res.json()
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
  const person = id => names[id] ?? (/^\d{17,20}$/.test(id) ? `user ${id}` : id)
  const on = time => time ? ` on ${new Date(time).toLocaleDateString(undefined, { dateStyle: 'medium' })}` : ''
  const facts = ({ note, buyer, by, made, redeemedBy, redeemed }) => [
    ['For', note],
    ['Paid by', buyer && person(buyer)],
    ['Made by', by && `${by === 'panel' ? 'the panel password' : person(by)}${on(made)}`],
    ['Claimed by', redeemedBy && `${person(redeemedBy)}${on(redeemed)}`]
  ].filter(([, text]) => text)
  const licenseBox = license => {
    const box = el('div', { className: 'license' })
    const show = () => {
      const list = facts(license)
      box.replaceChildren(
        el('div', { className: 'facts' }, [el('code', { textContent: license.key }), ...(list.length ? list.map(([label, text]) => el('span', {}, [el('b', { textContent: `${label} ` }), text])) : [el('span', { className: 'hint', textContent: 'Nobody wrote down who this is for.' })])]),
        el('button', { type: 'button', className: 'remove', textContent: 'Edit', onclick: edit })
      )
    }
    const edit = () => {
      const note = el('input', { type: 'text', maxLength: 100, value: license.note, placeholder: 'Who it\'s for' })
      const buyer = el('input', { type: 'text', maxLength: 100, value: license.buyer, placeholder: 'Who paid, a name or Discord ID' })
      box.replaceChildren(el('form', {
        className: 'inline',
        onsubmit: async e => {
          e.preventDefault()
          const res = await api(`/api/licenses/${encodeURIComponent(license.key)}`, 'PATCH', { note: note.value, buyer: buyer.value })
          if (!res.ok) return alert((await res.json()).error)
          loadLicenses()
        }
      }, [note, buyer, el('button', { className: 'primary', textContent: 'Save' }), el('button', { type: 'button', textContent: 'Cancel', onclick: show })]))
      note.focus()
    }
    show()
    return box
  }
  const serverBox = server => el('div', { className: 'licensed' }, [
    el('div', { className: 'licensed-top' }, [
      badge(server.name ?? '?', server.icon),
      el('div', { className: 'licensed-name' }, [el('span', { textContent: server.name ?? 'Server the bot left' }), el('small', { className: 'hint', textContent: server.id })]),
      el('span', { className: `status ${server.ends === null ? 'good' : server.ends > Date.now() ? 'warn' : 'bad'}`, textContent: ends(server.ends) }),
      revoke(server.id, server.name ?? server.id)
    ]),
    ...server.licenses.map(licenseBox),
    ...server.tickets.map(ticket => el('a', { className: 'ticket', href: ticket.url, target: '_blank', rel: 'noopener', textContent: `Open ticket #${ticket.id}: ${ticket.subject}` }))
  ])
  const unusedBox = license => el('div', { className: 'licensed' }, [
    el('div', { className: 'licensed-top' }, [el('div', { className: 'licensed-name' }, [license.days ? `${license.days} day(s)` : 'Forever']), revoke(license.key, license.key)]),
    licenseBox(license)
  ])
  const days = el('input', { type: 'number', min: 1, max: 3650, step: 1, placeholder: 'Days, empty for forever' })
  const count = el('input', { type: 'number', min: 1, max: 25, step: 1, value: 1, title: 'How many keys' })
  const note = el('input', { type: 'text', maxLength: 100, placeholder: 'Who it\'s for' })
  const buyer = el('input', { type: 'text', maxLength: 100, placeholder: 'Who paid, a name or Discord ID' })
  const generate = el('form', {
    className: 'inline',
    onsubmit: async e => {
      e.preventDefault()
      const res = await api('/api/licenses', 'POST', { days: days.valueAsNumber || 0, count: count.valueAsNumber || 1, note: note.value, buyer: buyer.value })
      const body = await res.json()
      if (!res.ok) return alert(body.error)
      loadLicenses(body.keys)
    }
  }, [days, count, note, buyer, el('button', { className: 'primary', textContent: 'Generate' })])
  const section = (name, children) => el('div', { className: 'row' }, [el('span', { className: 'key', textContent: name }), el('div', { className: 'list' }, children)])
  licenses.replaceChildren(
    el('h2', { textContent: 'Licenses' }),
    section('Servers', servers.length ? servers.map(serverBox) : [el('span', { className: 'entry hint', textContent: 'No servers have a license.' })]),
    section('Unused keys', unused.length ? unused.map(unusedBox) : [el('span', { className: 'entry hint', textContent: 'No unused keys.' })]),
    section('New keys', [generate, ...(made.length ? [el('textarea', { readOnly: true, rows: made.length, value: made.join('\n'), onfocus: e => e.target.select() })] : [])])
  )
}

async function load(quiet = false) {
  loginMessage.textContent = ''
  try {
    const res = await api('/api/me')
    const body = await res.json()
    if (!res.ok) {
      sessionStorage.removeItem('panelPassword')
      if (!quiet) loginMessage.textContent = body.error
      return
    }
    account = body
    owner = body.owner
    admin = body.admin
    canConfig = body.config
    home = body.home
    homeId = body.homeId
    homeIcon = body.icon
    name = body.name
    await loadServers()
    const first = servers.find(item => item.id === joining) ?? (canConfig ? null : servers.find(item => item.licensed) ?? servers[0])
    if (first) await loadServer(first.id)
    else if (canConfig) await loadConfig()
    else openNothing()
  } catch (err) {
    loginMessage.textContent = err.message
    return
  }
  if (password) sessionStorage.setItem('panelPassword', password)
  login.hidden = loginMessage.hidden = hero.hidden = true
  logoutButton.hidden = false
  draw()
}

async function logout(text = '') {
  await api('/auth/logout', 'POST').catch(() => {})
  sessionStorage.removeItem('panelPassword')
  password = null
  unsaved = false
  login.hidden = loginMessage.hidden = hero.hidden = false
  clearInterval(trackedTimer)
  clearInterval(joinTimer)
  showAll.clear()
  setup.hidden = fields.hidden = bar.hidden = licenses.hidden = tracked.hidden = todo.hidden = serverPick.hidden = logoutButton.hidden = install.hidden = notice.hidden = true
  loginMessage.textContent = text
  who.textContent = intro
  document.getElementById('password').value = ''
  say('')
}

document.getElementById('passwordLink').onclick = e => {
  e.target.hidden = true
  document.getElementById('passwordLogin').hidden = false
  document.getElementById('password').focus()
}

document.getElementById('passwordLogin').onsubmit = e => {
  e.preventDefault()
  password = document.getElementById('password').value
  load()
}

fields.oninput = todo.oninput = changed

logoutButton.onclick = () => {
  if (!unsaved || confirm('You have unsaved changes. Log out anyway?')) logout()
}

async function openInstall() {
  if (unsaved && !confirm('You have unsaved changes. Go to GitHub anyway?')) return
  const res = await api(`/api/servers/${serverId}/install`, 'POST')
  const body = await res.json()
  if (!res.ok) throw new Error(body.error)
  unsaved = false
  location.href = body.url
}

install.onclick = () => openInstall().catch(err => say(err.message, 'bad'))

document.getElementById('save').onclick = async () => {
  say('Saving...')
  try {
    const res = await api(serverId ? `/api/servers/${serverId}` : '/api/config', 'POST', data)
    const body = await res.json()
    if (res.status === 401) return logout(body.error)
    if (!res.ok) return say(body.error, 'bad')
    if (serverId) showServer(body)
    else {
      version = res.headers.get('x-config-version')
      data = body
    }
    await saveTodo()
    unsaved = false
    if (!simple()) drawFields()
    drawSetup()
    say('Saved, the bot is using it now.', 'good')
  } catch (err) {
    say(`Couldn't save: ${err.message}`, 'bad')
  }
}

addEventListener('beforeunload', e => {
  if (unsaved) e.preventDefault()
})

const params = new URLSearchParams(location.search)
const loginError = params.get('error')
const done = params.get('notice')
joining = params.get('server') ?? ''
const invited = joining
history.replaceState(null, '', '/')
load(true).then(() => {
  if (loginError && !login.hidden) loginMessage.textContent = loginError
  else if (loginError || done) tellTop(loginError || done, loginError ? 'bad' : 'good')
  else if (invited && invited === serverId) tellTop(`The bot is in ${servers.find(item => item.id === serverId).name} now!`)
})
