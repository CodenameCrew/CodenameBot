const login = document.getElementById('login')
const loginMessage = document.getElementById('loginMessage')
const fields = document.getElementById('fields')
const bar = document.getElementById('bar')
const message = document.getElementById('message')
let password = sessionStorage.getItem('panelPassword')
let data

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
  channels: 'Channel IDs that get every update not already sent to a routed channel in the same server.',
  routes: 'Channels for one kind of update each. A server with a routed channel skips its general channels for that kind.',
  commits: 'Channels for pushed commits.',
  officialPulls: 'Channels for pull requests on official repos.',
  unofficialPulls: 'Channels for pull requests on forks.',
  comments: 'Channels for issue, pull request and review comments.',
  commitChannels: 'Extra commit channels per repo. Use owner/repo, or just an owner to catch the rest of their repos. /setup commits fills them with older commits.',
  'commitChannels.*': key => key.includes('/') ? `Channel ID for commits from ${key}.` : `Channel ID for commits from ${key} repos that don't have their own entry.`,
  forums: 'Forum channels where threads are made for pull requests and issues.',
  'forums.*': key => ({ 'Engine PR': 'Threads for pull requests on official repos.', 'Library-Fork PR': 'Threads for pull requests on forks.', Issues: 'Threads for issues.' })[key] ?? 'Threads of this type.',
  channel: 'The forum channel ID.',
  tags: 'Forum tag IDs set on a thread when it closes. /setup forums fills these in.',
  'tags.*': key => ({ 'Accepted/Merged': 'Forum tag ID set when the pull request is merged.', Rejected: 'Forum tag ID set when the pull request is closed without merging.', Closed: 'Forum tag ID set when the issue is closed.' })[key] ?? `Forum tag ID for "${key}".`,
  labels: 'Forum tag IDs that match GitHub labels. /setup forums fills these in.',
  'labels.*': key => `Forum tag ID used for the GitHub label "${key}".`,
  bugSync: 'Mirrors bug report threads between two forums. Both have to be set for it to run.',
  publicForum: 'The public server\'s bug report forum channel ID.',
  devForum: 'The dev server\'s bug report forum channel ID.'
}

function tip(parent, key) {
  const text = tips[`${parent}.${key}`] ?? tips[`${parent}.*`] ?? tips[key]
  return typeof text === 'function' ? text(key) : text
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

function blank(value) {
  if (kind(value) === 'array') return []
  if (kind(value) === 'object') return Object.fromEntries(Object.keys(value).map(key => [key, blank(value[key])]))
  return { string: '', number: 0, boolean: false }[kind(value)]
}

function rows(obj, parent = '') {
  return Object.entries(obj).map(([key, value]) => {
    const group = kind(value) === 'object'
    const name = el(group ? 'summary' : 'span', { className: group ? '' : 'key', textContent: key })
    const text = tip(parent, key)
    if (text) name.dataset.tip = text
    if (group) return el('details', { open: true }, [name, ...rows(value, key)])
    return el(kind(value) === 'array' ? 'div' : 'label', { className: 'row' }, [name, field(value, next => obj[key] = next)])
  })
}

function field(value, set) {
  if (kind(value) === 'array') return list(value)
  if (kind(value) === 'object') return el('div', { className: 'box' }, rows(value))
  if (kind(value) === 'boolean') return el('input', { type: 'checkbox', checked: value, onchange: e => set(e.target.checked) })
  if (kind(value) === 'number') return el('input', { type: 'number', step: 'any', value, oninput: e => set(e.target.valueAsNumber) })
  return el('input', { type: 'text', value, spellcheck: false, oninput: e => set(e.target.value) })
}

function list(items) {
  // new items copy the shape of the existing ones, empty lists hold text
  const sample = kind(items[0]) === 'object' ? Object.assign({}, ...items) : items[0] ?? ''
  if (kind(sample) === 'object') items.forEach((item, i) => items[i] = { ...blank(sample), ...item })
  const box = el('div', { className: 'list' })
  const draw = () => box.replaceChildren(
    ...items.map((item, i) => el('div', { className: 'item' }, [
      field(item, next => items[i] = next),
      el('button', { type: 'button', className: 'remove', textContent: '✕', title: 'Remove', onclick: () => { items.splice(i, 1); draw(); say('Unsaved changes.') } })
    ])),
    el('button', { type: 'button', className: 'add', textContent: '+ Add', onclick: () => { items.push(blank(sample)); draw(); say('Unsaved changes.') } })
  )
  draw()
  return box
}

function api(method, body) {
  return fetch('/api/config', {
    method,
    headers: { authorization: password, 'content-type': 'application/json' },
    body: body && JSON.stringify(body)
  })
}

async function load() {
  loginMessage.textContent = ''
  try {
    const res = await api('GET')
    if (!res.ok) throw new Error(res.status === 401 ? 'Wrong password.' : `Loading failed (${res.status}).`)
    data = await res.json()
  } catch (err) {
    sessionStorage.removeItem('panelPassword')
    loginMessage.textContent = err.message
    return
  }
  sessionStorage.setItem('panelPassword', password)
  login.hidden = loginMessage.hidden = true
  fields.hidden = bar.hidden = false
  fields.replaceChildren(...rows(data))
}

login.onsubmit = e => {
  e.preventDefault()
  password = document.getElementById('password').value
  load()
}

fields.oninput = () => say('Unsaved changes.')

document.getElementById('save').onclick = async () => {
  say('Saving...')
  try {
    const res = await api('POST', data)
    const body = await res.json()
    if (!res.ok) return say(body.error, 'bad')
    say('Saved, the bot is using it now.', 'good')
  } catch (err) {
    say(`Couldn't save: ${err.message}`, 'bad')
  }
}

if (password) load()
