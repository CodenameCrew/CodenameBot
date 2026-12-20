import { ctx } from './ctx.js'

const etags = new Map()
const limits = new Map()

export const limitedUntil = token => token ? limits.get(token) ?? 0 : ctx.rateLimitedUntil
export const tryGh = (path, token) => gh(path, token).catch(err => {
  if (Date.now() < limitedUntil(token) || !/^github (403|404|410) /.test(err.message)) throw err
  return null
})

export async function graphql(query, token) {
  const auth = token ?? process.env.GITHUB_TOKEN
  if (!auth) return null
  const res = await fetch('https://api.github.com/graphql', { method: 'POST', headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json', 'user-agent': 'cne-bot' }, body: JSON.stringify({ query }) })
  if (!res.ok) return null
  return (await res.json()).data ?? null
}

export async function gh(path, token) {
  const url = `https://api.github.com${path}`
  const key = `${token ?? ''} ${url}`
  const cached = etags.get(key)
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'cne-bot' }
  const auth = token ?? process.env.GITHUB_TOKEN
  if (auth) headers.authorization = `Bearer ${auth}`
  if (cached) headers['if-none-match'] = cached.etag

  const res = await fetch(url, { headers })
  if (res.status === 304) return cached.data
  if (res.status === 403 || res.status === 429) {
    const retryAfter = res.headers.get('retry-after')
    const until = retryAfter ? Date.now() + Number(retryAfter) * 1000 : res.headers.get('x-ratelimit-remaining') === '0' ? Number(res.headers.get('x-ratelimit-reset')) * 1000 : 0
    if (until && token) limits.set(token, until)
    else if (until) ctx.rateLimitedUntil = until
  }
  if (!res.ok) throw new Error(`github ${res.status} on ${path}: ${(await res.text()).slice(0, 200)}`)

  const data = await res.json()
  if (etags.size > 20000) etags.clear()
  if (res.headers.get('etag')) etags.set(key, { etag: res.headers.get('etag'), data })
  return data
}

export async function ghText(path, token) {
  const auth = token ?? process.env.GITHUB_TOKEN
  const res = await fetch(`https://api.github.com${path}`, { headers: { accept: 'application/vnd.github.raw', 'user-agent': 'cne-bot', ...(auth && { authorization: `Bearer ${auth}` }) } })
  if (!res.ok) throw new Error(`github ${res.status} on ${path}`)
  return res.text()
}
