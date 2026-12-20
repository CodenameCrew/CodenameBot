import fs from 'fs'
import crypto from 'crypto'
import { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js'
import { panelUrl } from './config.js'
import { gh } from './github.js'
import { load, persist } from './db.js'

const keyFile = new URL(`../${process.env.GITHUB_APP_KEY_FILE || 'github-app.pem'}`, import.meta.url)
const tokens = new Map()
const broken = new Map()
const pending = new Map()
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
export const links = load('links')

export const oauthReady = () => !!(process.env.GITHUB_APP_CLIENT_ID && process.env.GITHUB_APP_CLIENT_SECRET)
export const appReady = () => oauthReady() && !!(process.env.GITHUB_APP_ID && process.env.GITHUB_APP_SLUG) && fs.existsSync(keyFile)
export const installUrl = state => `https://github.com/apps/${process.env.GITHUB_APP_SLUG}/installations/new?state=${state}`
export const authorizeUrl = state => `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id: process.env.GITHUB_APP_CLIENT_ID, redirect_uri: `${panelUrl}/github/callback`, state })}`

function appJwt() {
  const now = Math.floor(Date.now() / 1000)
  const body = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 540, iss: process.env.GITHUB_APP_ID })}`
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), fs.readFileSync(keyFile)).toString('base64url')}`
}

export async function installationToken(id) {
  const cached = tokens.get(id)
  if (cached && cached.expires - Date.now() > 300000) return cached.token
  if (broken.get(id) > Date.now()) throw new Error('app not installed')
  const res = await fetch(`https://api.github.com/app/installations/${id}/access_tokens`, { method: 'POST', headers: { accept: 'application/vnd.github+json', 'user-agent': 'cne-bot', authorization: `Bearer ${appJwt()}` } })
  const body = await res.json()
  if (res.status === 404 || res.status === 403) {
    broken.set(id, Date.now() + 600000)
    throw new Error('app not installed')
  }
  if (!res.ok) throw new Error(`github ${res.status} on installation ${id}: ${body.message}`)
  tokens.set(id, { token: body.token, expires: new Date(body.expires_at).getTime() })
  return body.token
}

export const cachedToken = id => tokens.get(id)?.token

export function begin(entry) {
  for (const [key, value] of pending) if (value.expires < Date.now()) pending.delete(key)
  const state = crypto.randomBytes(16).toString('hex')
  pending.set(state, { ...entry, expires: Date.now() + 600000 })
  return state
}

async function userToken(code) {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'cne-bot' },
    body: JSON.stringify({ client_id: process.env.GITHUB_APP_CLIENT_ID, client_secret: process.env.GITHUB_APP_CLIENT_SECRET, code })
  })
  const body = await res.json()
  if (!body.access_token) throw new Error(body.error_description ?? 'GitHub login failed, try again.')
  return body.access_token
}

export async function finish({ code, state, installation_id: installationId, setup_action: action }) {
  const entry = typeof state === 'string' && pending.get(state)
  pending.delete(state)
  if (!entry || entry.expires < Date.now()) throw new Error('That link ran out or didn\'t come from the bot. Run /github install or /link github again for a new one.')
  if (action === 'request') throw new Error('An organization owner has to approve the GitHub App first. Once they do, run /github install again.')
  if (typeof code !== 'string') throw new Error('GitHub didn\'t send a login code. Turn on "Request user authorization (OAuth) during installation" in the GitHub App settings.')
  const token = await userToken(code)
  const user = await gh('/user', token)
  if (entry.kind === 'link') {
    links[entry.user] = { login: user.login, id: user.id }
    persist('links', links)
    return { entry, login: user.login }
  }
  const { installations } = await gh('/user/installations?per_page=100', token)
  const installation = installations.find(item => String(item.id) === String(installationId))
  if (!installation) throw new Error('Your GitHub account can\'t see that installation. Install the app on an account or organization you manage.')
  return { entry, installation }
}

export function verifyWebhook(body, signature) {
  const secret = process.env.GITHUB_WEBHOOK_SECRET
  if (!secret || typeof signature !== 'string' || !Buffer.isBuffer(body)) return false
  const want = Buffer.from(`sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`)
  const got = Buffer.from(signature)
  return want.length === got.length && crypto.timingSafeEqual(want, got)
}

export const discordIdsFor = logins => {
  const wanted = logins.filter(Boolean).map(login => login.toLowerCase())
  return Object.entries(links).filter(([, link]) => wanted.includes(link.login.toLowerCase())).map(([id]) => id)
}

export const mentioned = text => [...new Set([...(text ?? '').replace(/```[\s\S]*?```|`[^`]*`/g, '').matchAll(/(?<![\w/@])@([a-z\d](?:[a-z\d-]{0,38}))(?![\w/])/gi)].map(match => match[1]))]

export const linkCommand = new SlashCommandBuilder().setName('link').setDescription('Link your GitHub account, so GitHub mentions and review requests ping you here')
  .addSubcommand(sub => sub.setName('github').setDescription('Link or change your GitHub account'))
  .addSubcommand(sub => sub.setName('show').setDescription('Show which GitHub account you linked'))
  .addSubcommand(sub => sub.setName('remove').setDescription('Unlink your GitHub account'))

export function link(interaction) {
  const sub = interaction.options.getSubcommand()
  const mine = links[interaction.user.id]
  if (sub === 'show') return mine ? `You're linked to GitHub @${mine.login}.` : 'You haven\'t linked a GitHub account, use `/link github`.'
  if (sub === 'remove') {
    if (!mine) return 'You haven\'t linked a GitHub account.'
    delete links[interaction.user.id]
    persist('links', links)
    return `Unlinked GitHub @${mine.login}.`
  }
  if (!oauthReady()) return 'GitHub linking isn\'t set up on this bot yet.'
  return {
    content: 'Log in with GitHub to link your account. The button works once, for 10 minutes.',
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Link GitHub').setURL(authorizeUrl(begin({ kind: 'link', user: interaction.user.id }))))]
  }
}
