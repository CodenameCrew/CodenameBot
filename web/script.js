const login = document.getElementById('login')
const loginMessage = document.getElementById('loginMessage')
const fields = document.getElementById('fields')
const bar = document.getElementById('bar')
const message = document.getElementById('message')
let password = sessionStorage.getItem('panelPassword')
let data

const kind = value => Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value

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

function rows(obj) {
  return Object.entries(obj).map(([key, value]) => {
    if (kind(value) === 'object') return el('details', { open: true }, [el('summary', { textContent: key }), ...rows(value)])
    return el(kind(value) === 'array' ? 'div' : 'label', { className: 'row' }, [
      el('span', { className: 'key', textContent: key }),
      field(value, next => obj[key] = next)
    ])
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
