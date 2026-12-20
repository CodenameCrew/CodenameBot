import fs from 'fs'
import { fileURLToPath } from 'url'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(fileURLToPath(new URL('../bot.db', import.meta.url)))
db.exec('PRAGMA journal_mode = WAL')
db.exec('CREATE TABLE IF NOT EXISTS rows (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (kind, id))')
const upsert = db.prepare('INSERT INTO rows (kind, id, data) VALUES (?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data')
const remove = db.prepare('DELETE FROM rows WHERE kind = ? AND id = ?')
const select = db.prepare('SELECT id, data FROM rows WHERE kind = ?')
const written = {}

export function load(kind) {
  const rows = select.all(kind)
  written[kind] = new Map(rows.map(({ id, data }) => [id, data]))
  return Object.fromEntries(rows.map(({ id, data }) => [id, JSON.parse(data)]))
}

export function persist(kind, values) {
  const seen = written[kind] ??= new Map(select.all(kind).map(({ id, data }) => [id, data]))
  db.exec('BEGIN')
  try {
    for (const [id, value] of Object.entries(values)) {
      const data = JSON.stringify(value)
      if (data === undefined || seen.get(id) === data) continue
      upsert.run(kind, id, data)
      seen.set(id, data)
    }
    for (const id of [...seen.keys()]) {
      if (values[id] !== undefined) continue
      remove.run(kind, id)
      seen.delete(id)
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    delete written[kind]
    throw err
  }
}

const flags = load('flags')
export const flagged = name => !!flags[name]

export function flag(name) {
  if (flags[name]) return
  flags[name] = true
  persist('flags', flags)
}

export function migrate(file, write) {
  const path = fileURLToPath(file)
  if (!fs.existsSync(path)) return
  write(JSON.parse(fs.readFileSync(path, 'utf8')))
  fs.renameSync(path, `${path}.bak`)
  console.log(`moved ${path.split(/[\\/]/).pop()} into bot.db, the old file is now ${path.split(/[\\/]/).pop()}.bak`)
}
