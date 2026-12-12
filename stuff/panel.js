import crypto from 'crypto'
import { fileURLToPath } from 'url'
import express from 'express'
import { ChannelType, PermissionFlagsBits, PermissionsBitField } from 'discord.js'
import { config, applyConfig, saveConfig, panelUrl, inviteUrl } from './config.js'
import { ctx } from './ctx.js'
import { owners, licensed, until, makeKeys, revokeLicenses, licenseList } from './licenses.js'

const webDir = fileURLToPath(new URL('../web', import.meta.url))
const redirectUri = `${panelUrl}/auth/callback`
const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: panelUrl.startsWith('https:'), path: '/' }
const week = 7 * 86400000
const sessions = new Map()
const hash = text => crypto.createHash('sha256').update(text).digest()
const kind = value => Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
const channelKinds = { [ChannelType.GuildForum]: 'forum', [ChannelType.GuildAnnouncement]: 'announcement', [ChannelType.GuildVoice]: 'voice', [ChannelType.GuildStageVoice]: 'stage', [ChannelType.GuildCategory]: 'category' }
const pickable = { [ChannelType.GuildText]: 'text', [ChannelType.GuildAnnouncement]: 'text', [ChannelType.GuildForum]: 'forum' }
const feedKinds = ['commits', 'officialPulls', 'unofficialPulls', 'comments']
const configVersion = () => hash(JSON.stringify(config)).toString('hex')

function guildChannels(guild) {
  return [...guild.channels.cache.values()]
    .filter(channel => pickable[channel.type])
    .sort((a, b) => (a.parent?.rawPosition ?? -1) - (b.parent?.rawPosition ?? -1) || (a.parentId ?? '').localeCompare(b.parentId ?? '') || a.rawPosition - b.rawPosition)
    .map(channel => ({ id: channel.id, name: channel.name, kind: pickable[channel.type], category: channel.parent?.name ?? '' }))
}

function serverInfo(guild) {
  const here = ids => (ids ?? []).filter(id => guild.channels.cache.has(id))
  return {
    id: guild.id,
    name: guild.name,
    ends: until(guild.id),
    channels: guildChannels(guild).filter(channel => channel.kind === 'text'),
    feeds: {
      channels: here(config.channels),
      routes: Object.fromEntries(feedKinds.map(key => [key, here(config.routes[key])])),
      noComments: config.noCommentGuilds.includes(guild.id)
    }
  }
}

const cookies = req => Object.fromEntries((req.get('cookie') ?? '').split(';').map(part => part.trim().split('=')))

function sessionOf(req) {
  const id = cookies(req).session
  const session = sessions.get(id)
  if (session?.expires > Date.now()) return session
  sessions.delete(id)
}

async function discordApi(path, options) {
  const res = await fetch(`https://discord.com/api/v10${path}`, options)
  const body = await res.json()
  if (!res.ok) throw new Error(body.error_description ?? body.message ?? body.error ?? `discord said ${res.status}`)
  return body
}

async function managedGuild(session, guildId) {
  const guild = ctx.client.guilds.cache.get(guildId)
  if (!guild || !licensed(guildId)) return
  const member = await guild.members.fetch({ user: session.userId, force: true }).catch(() => null)
  if (member?.permissions.has(PermissionFlagsBits.ManageGuild)) return guild
}

function discordInfo() {
  const names = {}
  const servers = []
  for (const guild of ctx.client.guilds.cache.values()) {
    for (const role of guild.roles.cache.values()) names[role.id] = `@${role.name} · ${guild.name}`
    for (const emoji of guild.emojis.cache.values()) names[emoji.id] = `:${emoji.name}: · ${guild.name}`
    for (const channel of guild.channels.cache.values()) {
      names[channel.id] = `#${channel.name}${channelKinds[channel.type] ? ` (${channelKinds[channel.type]})` : ''} · ${guild.name}`
      for (const tag of channel.availableTags ?? []) names[tag.id] = `${tag.name} tag · #${channel.name}`
    }
    names[guild.id] = `${guild.name} (server)`
    servers.push({ id: guild.id, name: guild.name, channels: guildChannels(guild) })
  }
  return { names, servers: servers.sort((a, b) => a.name.localeCompare(b.name)) }
}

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

  app.get('/invite', (req, res) => {
    const clientId = ctx.client?.application?.id
    if (!clientId) return res.redirect(`/?error=${encodeURIComponent('The bot is still starting, try the invite link again in a moment.')}`)
    res.redirect(inviteUrl(clientId))
  })

  app.get('/auth/login', (req, res) => {
    const clientId = ctx.client?.application?.id
    if (!clientId || !process.env.DISCORD_CLIENT_SECRET) return res.redirect(`/?error=${encodeURIComponent('Discord login isn\'t set up yet.')}`)
    const state = crypto.randomBytes(16).toString('hex')
    res.cookie('oauthState', state, { ...cookieOptions, maxAge: 600000 })
    res.redirect(`https://discord.com/oauth2/authorize?${new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirectUri, scope: 'identify guilds', state, prompt: 'none' })}`)
  })

  app.get('/auth/callback', async (req, res) => {
    const fail = text => res.clearCookie('oauthState', cookieOptions).redirect(`/?error=${encodeURIComponent(text)}`)
    const { code, state } = req.query
    if (typeof code !== 'string' || typeof state !== 'string' || state !== cookies(req).oauthState) return fail('Discord login failed, try again.')
    try {
      const token = await discordApi('/oauth2/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: ctx.client.application.id, client_secret: process.env.DISCORD_CLIENT_SECRET }) })
      const headers = { authorization: `Bearer ${token.access_token}` }
      const [user, guilds] = await Promise.all([discordApi('/users/@me', { headers }), discordApi('/users/@me/guilds', { headers })])
      for (const [key, session] of sessions) if (session.expires < Date.now()) sessions.delete(key)
      const id = crypto.randomBytes(32).toString('hex')
      sessions.set(id, {
        userId: user.id,
        name: user.global_name ?? user.username,
        guilds: guilds.filter(guild => guild.owner || new PermissionsBitField(BigInt(guild.permissions)).has(PermissionFlagsBits.ManageGuild)).map(guild => guild.id),
        expires: Date.now() + week
      })
      res.clearCookie('oauthState', cookieOptions).cookie('session', id, { ...cookieOptions, maxAge: week }).redirect('/')
    } catch (err) {
      fail(`Discord login failed: ${err.message}`)
    }
  })

  app.post('/auth/logout', (req, res) => {
    sessions.delete(cookies(req).session)
    res.clearCookie('session', cookieOptions).json({})
  })

  app.use('/api', (req, res, next) => {
    if (crypto.timingSafeEqual(hash(req.get('authorization') ?? ''), hash(password))) {
      req.owner = true
      return next()
    }
    req.session = sessionOf(req)
    if (!req.session) return res.status(401).json({ error: req.get('authorization') ? 'Wrong password.' : 'Log in first.' })
    req.owner = owners.includes(req.session.userId)
    next()
  })

  const ownerOnly = (req, res, next) => req.owner ? next() : res.status(403).json({ error: 'Only the bot owners can do that.' })
  const ready = (req, res, next) => ctx.client?.isReady() ? next() : res.status(503).json({ error: 'The bot isn\'t connected to Discord.' })
  const serverAccess = async (req, res, next) => {
    if (!req.session) return res.status(403).json({ error: 'Log in with Discord for this.' })
    req.guild = await managedGuild(req.session, req.params.id)
    if (!req.guild) return res.status(403).json({ error: 'You need Manage Server in a licensed server the bot is in.' })
    next()
  }

  app.get('/api/me', (req, res) => res.json({ owner: req.owner, name: req.session?.name ?? null }))

  app.get('/api/servers', ready, async (req, res) => {
    if (!req.session) return res.json([])
    const guilds = (await Promise.all(req.session.guilds.map(id => managedGuild(req.session, id)))).filter(Boolean)
    res.json(guilds.map(guild => ({ id: guild.id, name: guild.name })).sort((a, b) => a.name.localeCompare(b.name)))
  })

  app.get('/api/config', ownerOnly, (req, res) => res.set('x-config-version', configVersion()).json(config))

  app.get('/api/discord', ownerOnly, (req, res) => {
    if (!ctx.client?.isReady()) return res.status(503).json({ error: 'The bot isn\'t connected to Discord.' })
    res.json(discordInfo())
  })

  app.post('/api/config', ownerOnly, express.json(), (req, res) => {
    if (req.get('x-config-version') !== configVersion()) return res.status(409).json({ error: 'The config changed since you loaded it (a command or a server saved something). Reload the page to get the latest, then redo your edits.' })
    const problem = check(config, req.body, 'config')
    if (problem) return res.status(400).json({ error: problem })
    saveConfig(req.body)
    applyConfig(req.body)
    res.set('x-config-version', configVersion()).json(config)
  })

  app.get('/api/licenses', ownerOnly, (req, res) => {
    const { servers, unused } = licenseList()
    res.json({ servers: servers.map(server => ({ ...server, name: ctx.client?.guilds.cache.get(server.id)?.name ?? null })), unused })
  })

  app.post('/api/licenses', ownerOnly, express.json(), (req, res) => {
    const { days, count, note } = req.body ?? {}
    if (!Number.isInteger(days) || days < 0 || days > 3650) return res.status(400).json({ error: 'Days has to be a whole number from 1 to 3650, or 0 for forever.' })
    if (!Number.isInteger(count) || count < 1 || count > 25) return res.status(400).json({ error: 'You can make 1 to 25 keys at a time.' })
    if (typeof note !== 'string' || note.length > 100) return res.status(400).json({ error: 'The note has to be text, 100 characters at most.' })
    res.json({ keys: makeKeys(days, count, note.trim(), 'panel') })
  })

  app.delete('/api/licenses/:target', ownerOnly, (req, res) => res.json({ deleted: revokeLicenses(req.params.target.trim()) }))

  app.get('/api/servers/:id', ready, serverAccess, (req, res) => res.json(serverInfo(req.guild)))

  app.post('/api/servers/:id', ready, serverAccess, express.json(), (req, res) => {
    const problem = check({ channels: [''], routes: Object.fromEntries(feedKinds.map(key => [key, ['']])), noComments: false }, req.body, 'settings')
    if (problem) return res.status(400).json({ error: problem })
    const clean = ids => [...new Set(ids.filter(Boolean))]
    const channels = clean(req.body.channels)
    const routes = Object.fromEntries(feedKinds.map(key => [key, clean(req.body.routes[key])]))
    const bad = [...channels, ...Object.values(routes).flat()].find(id => pickable[req.guild.channels.cache.get(id)?.type] !== 'text')
    if (bad) return res.status(400).json({ error: `${bad} isn't a text channel in ${req.guild.name}.` })

    const others = ids => (ids ?? []).filter(id => !req.guild.channels.cache.has(id))
    config.channels = [...others(config.channels), ...channels]
    for (const key of feedKinds) {
      const next = [...others(config.routes[key]), ...routes[key]]
      if (next.length || config.routes[key]) config.routes[key] = next
    }
    config.noCommentGuilds = [...config.noCommentGuilds.filter(id => id !== req.guild.id), ...(req.body.noComments ? [req.guild.id] : [])]
    saveConfig()
    applyConfig(config)
    res.json(serverInfo(req.guild))
  })

  app.use(express.static(webDir))
  app.use((err, req, res, next) => res.status(err.status ?? 500).json({ error: err.message }))

  const port = process.env.SERVER_PORT || 3000
  app.listen(port, err => console.log(err ? `config panel failed: ${err.message}` : `config panel on port ${port}`))
}
