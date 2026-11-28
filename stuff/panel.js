import crypto from 'crypto'
import { fileURLToPath } from 'url'
import express from 'express'
import { config, applyConfig, saveConfig } from './config.js'

const webDir = fileURLToPath(new URL('../web', import.meta.url))
const hash = text => crypto.createHash('sha256').update(text).digest()
const kind = value => Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value

function check(want, got, path) {
  if (kind(got) !== kind(want)) return `${path} should be ${kind(want)}, got ${kind(got)}`
  if (kind(want) === 'array') {
    // items have to look like the current ones, empty lists hold text
    const item = kind(want[0]) === 'object' ? Object.assign({}, ...want) : want[0] ?? ''
    for (const [i, value] of got.entries()) {
      const problem = check(item, value, `${path}[${i}]`)
      if (problem) return problem
    }
  }
  if (kind(want) === 'object') {
    const unknown = Object.keys(got).find(key => !Object.hasOwn(want, key))
    if (unknown) return `${path} has an unknown key "${unknown}"`
    for (const key of Object.keys(want)) {
      if (!Object.hasOwn(got, key)) return `${path} is missing "${key}"`
      const problem = check(want[key], got[key], `${path}.${key}`)
      if (problem) return problem
    }
  }
}

export function startPanel() {
  const password = process.env.PANEL_PASSWORD
  if (!password) return console.log('no PANEL_PASSWORD in .env, config panel is off')

  const app = express()

  app.use('/api', (req, res, next) => {
    if (crypto.timingSafeEqual(hash(req.get('authorization') ?? ''), hash(password))) return next()
    res.status(401).json({ error: 'Wrong password.' })
  })

  app.get('/api/config', (req, res) => res.json(config))

  app.post('/api/config', express.json(), (req, res) => {
    const problem = check(config, req.body, 'config')
    if (problem) return res.status(400).json({ error: problem })
    saveConfig(req.body)
    applyConfig(req.body)
    res.json(config)
  })

  app.use(express.static(webDir))
  app.use((err, req, res, next) => res.status(err.status ?? 500).json({ error: err.message }))

  const port = process.env.SERVER_PORT || 3000
  app.listen(port, err => console.log(err ? `config panel failed: ${err.message}` : `config panel on port ${port}`))
}
