import fs from 'fs'
import crypto from 'crypto'
import { fileURLToPath } from 'url'
import express from 'express'
import { ChannelType, PermissionFlagsBits, PermissionsBitField } from 'discord.js'
import { config, applyConfig, saveConfig, oldConfig, panelUrl, inviteUrl, invitePermissions, homeGuild, store } from './config.js'
import { ctx } from './ctx.js'
import { owners, licensed, until, makeKeys, revokeLicenses, editLicenses, licenseList, claimKey, canClaim, spareLicense } from './licenses.js'
import { feeds, feedOf, forumKinds, codeModes, failing, explain, repoLimit, saveFeeds, setRepos, tokenLogin, findRepo, problems, connected, feedToken, linkInstallation, dropInstallation, startDigest, canSend } from './feeds.js'
import { appReady, begin, installUrl, finish, verifyWebhook } from './app.js'
import { prepareForums } from './forums.js'
import { wake, ownedRepos, homeRepos, seen } from './poll.js'
import { gh } from './github.js'
import { openRepo } from './access.js'
import { repoName, cleanChannels, cleanBranches } from './routes.js'
import { ticketsOf } from './tickets.js'
import { todoSettings, setupTodo } from './todo.js'

const webDir = fileURLToPath(new URL('../web', import.meta.url))
const webFile = name => fs.readFileSync(new URL(`../web/${name}`, import.meta.url))
const redirectUri = `${panelUrl}/auth/callback`
const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: panelUrl.startsWith('https:'), path: '/' }
const week = 7 * 86400000
const sessions = new Map()
const hash = text => crypto.createHash('sha256').update(text).digest()
const kind = value => Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
const channelKinds = { [ChannelType.GuildForum]: 'forum', [ChannelType.GuildAnnouncement]: 'announcement', [ChannelType.GuildVoice]: 'voice', [ChannelType.GuildStageVoice]: 'stage', [ChannelType.GuildCategory]: 'category' }
const pickable = { [ChannelType.GuildText]: 'text', [ChannelType.GuildAnnouncement]: 'text', [ChannelType.GuildForum]: 'forum' }
const iconOf = guild => guild?.icon ? guild.iconURL({ size: 64 }) : null
const same = (a, b) => a.toLowerCase() === b.toLowerCase()
const configVersion = () => hash(JSON.stringify(config)).toString('hex')

function guildChannels(guild) {
  return [...guild.channels.cache.values()]
    .filter(channel => pickable[channel.type])
    .sort((a, b) => (a.parent?.rawPosition ?? -1) - (b.parent?.rawPosition ?? -1) || (a.parentId ?? '').localeCompare(b.parentId ?? '') || a.rawPosition - b.rawPosition)
    .map(channel => ({ id: channel.id, name: channel.name, kind: pickable[channel.type], category: channel.parent?.name ?? '' }))
}

function guildRoles(guild) {
  return [...guild.roles.cache.values()]
    .filter(role => role.id !== guild.id && !role.managed)
    .sort((a, b) => b.position - a.position)
    .map(role => ({ id: role.id, name: role.name, kind: 'role', category: 'Roles' }))
}

const serverShape = {
  token: '',
  repos: [''],
  threads: Object.fromEntries(Object.keys(forumKinds).map(type => [type, ''])),
  builds: [''],
  diffs: '',
  ignoreBots: false,
  ignoreUsers: [''],
  skipWords: [''],
  ignoreLabels: [''],
  releasePing: '',
  digest: { every: '', channel: '' },
  previews: true
}

function serverInfo(guild) {
  const feed = feeds[guild.id]
  const one = id => guild.channels.cache.has(id) ? id : ''
  const repos = feed?.repos ?? []
  return {
    id: guild.id,
    name: guild.name,
    ends: until(guild.id),
    login: feed?.login ?? null,
    installed: !!feed?.installation,
    connected: connected(feed),
    canInstall: appReady(),
    blocked: [...guild.channels.cache.values()].filter(channel => pickable[channel.type] === 'text' && canSend(channel, { client: ctx.client })).map(channel => channel.id),
    problems: problems(feed),
    channels: [...guildChannels(guild), ...guildRoles(guild)],
    feeds: {
      token: '',
      repos,
      channels: Object.fromEntries(Object.entries(feed?.channels ?? {}).filter(([id]) => one(id))),
      branches: feed?.branches ?? {},
      threads: Object.fromEntries(Object.keys(forumKinds).map(type => [type, one(feed?.forums[type]?.channel)])),
      builds: feed?.builds ?? [],
      diffs: feed?.diffs ?? 'public',
      ignoreBots: feed?.ignoreBots ?? false,
      ignoreUsers: feed?.ignoreUsers ?? [],
      skipWords: feed?.skipWords ?? [],
      ignoreLabels: feed?.ignoreLabels ?? [],
      releasePing: guild.roles.cache.has(feed?.releasePing) ? feed.releasePing : '',
      digest: { every: feed?.digest.every ?? '', channel: one(feed?.digest.channel) },
      previews: feed?.previews ?? true
    }
  }
}

function trackedRepos(names, states, guild) {
  return names.map(name => {
    const key = `${guild?.id ?? ''} ${name}`
    const state = Object.entries(states ?? {}).find(([repo]) => same(repo, name))?.[1]
    return { name, server: guild?.name ?? null, seen: seen.get(key) ?? null, problem: failing.has(key) ? explain(failing.get(key)) : null, branches: Object.keys(state?.branches ?? {}) }
  })
}

function readRepo(text) {
  const name = repoName(text)
  if (!name) throw new Error(`"${text.slice(0, 100)}" isn't a GitHub link, owner or owner/repo.`)
  return name
}

const readRepos = list => [...new Map(list.map(text => text.trim()).filter(Boolean).map(readRepo).map(name => [name.toLowerCase(), name])).values()]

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

async function ownGuild(req, guildId) {
  const guild = ctx.client.guilds.cache.get(guildId)
  if (!guild || req.admin) return guild
  const member = await guild.members.fetch({ user: req.session.userId, force: true }).catch(() => null)
  if (member?.permissions.has(PermissionFlagsBits.ManageGuild)) return guild
}

const managedGuild = async (req, guildId) => licensed(guildId) ? ownGuild(req, guildId) : undefined

const managesHome = async req => !!req.session?.guilds.includes(homeGuild) && !!ctx.client?.isReady() && !!await managedGuild(req, homeGuild)

function configGuilds() {
  const ids = JSON.stringify(config).match(/\d{17,20}/g) ?? []
  return [...ctx.client.guilds.cache.values()].filter(guild => guild.id === homeGuild || ids.some(id => id === guild.id || guild.channels.cache.has(id) || guild.roles.cache.has(id) || guild.emojis.cache.has(id))).map(guild => guild.id)
}

function discordInfo(only) {
  const names = {}
  const servers = []
  for (const guild of ctx.client.guilds.cache.values()) {
    if (only && !only.includes(guild.id)) continue
    for (const role of guild.roles.cache.values()) names[role.id] = `@${role.name} · ${guild.name}`
    for (const emoji of guild.emojis.cache.values()) names[emoji.id] = `:${emoji.name}: · ${guild.name}`
    for (const channel of guild.channels.cache.values()) {
      names[channel.id] = `#${channel.name}${channelKinds[channel.type] ? ` (${channelKinds[channel.type]})` : ''} · ${guild.name}`
      for (const tag of channel.availableTags ?? []) names[tag.id] = `${tag.name} tag · #${channel.name}`
    }
    names[guild.id] = `${guild.name} (server)`
    servers.push({ id: guild.id, name: guild.name, icon: iconOf(guild), channels: [...guildChannels(guild), ...guildRoles(guild)] })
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

  const authorize = (res, params) => {
    const state = crypto.randomBytes(16).toString('hex')
    res.cookie('oauthState', state, { ...cookieOptions, maxAge: 1800000 })
    res.redirect(`https://discord.com/oauth2/authorize?${new URLSearchParams({ client_id: ctx.client.application.id, response_type: 'code', redirect_uri: redirectUri, state, ...params })}`)
  }

  app.get('/invite', (req, res) => {
    const clientId = ctx.client?.application?.id
    if (!clientId) return res.redirect(`/?error=${encodeURIComponent('The bot is still starting, try the invite link again in a moment.')}`)
    if (!process.env.DISCORD_CLIENT_SECRET) return res.redirect(inviteUrl(clientId))
    authorize(res, { scope: 'bot applications.commands identify guilds', permissions: invitePermissions })
  })

  app.get('/auth/login', (req, res) => {
    if (!ctx.client?.application?.id || !process.env.DISCORD_CLIENT_SECRET) return res.redirect(`/?error=${encodeURIComponent('Discord login isn\'t set up yet.')}`)
    authorize(res, { scope: 'identify guilds', prompt: 'none' })
  })

  app.get('/auth/callback', async (req, res) => {
    const fail = text => res.clearCookie('oauthState', cookieOptions).redirect(`/?error=${encodeURIComponent(text)}`)
    const { code, state, error, guild_id: invited } = req.query
    if (error === 'access_denied' && state === cookies(req).oauthState) return fail('You cancelled it on Discord, nothing was changed.')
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
      res.clearCookie('oauthState', cookieOptions).cookie('session', id, { ...cookieOptions, maxAge: week }).redirect(/^\d{17,20}$/.test(invited) ? `/?server=${invited}` : '/')
    } catch (err) {
      fail(`Discord login failed: ${err.message}`)
    }
  })

  app.post('/auth/logout', (req, res) => {
    sessions.delete(cookies(req).session)
    res.clearCookie('session', cookieOptions).json({})
  })

  app.get('/github/callback', async (req, res) => {
    const go = (key, text, server) => res.redirect(`/?${key}=${encodeURIComponent(text)}${server ? `&server=${server}` : ''}`)
    try {
      const done = await finish(req.query)
      if (done.login) return go('notice', `Linked GitHub @${done.login}. GitHub mentions and review requests ping you in Discord now.`)
      const guild = ctx.client?.guilds.cache.get(done.entry.guild)
      if (!guild || !licensed(guild.id)) return go('error', 'The bot isn\'t in that server anymore, or its license ran out.')
      const feed = await linkInstallation(done.entry, done.installation)
      go('notice', `Connected GitHub @${feed.login} to ${guild.name}. ${feed.repos.length ? `Watching ${feed.repos.join(', ')}.` : 'Pick your repos with /github repo add or here.'}`, guild.id)
    } catch (err) {
      go('error', err.message)
    }
  })

  app.post('/github/webhook', express.raw({ type: () => true, limit: '25mb' }), (req, res) => {
    if (!verifyWebhook(req.body, req.get('x-hub-signature-256'))) return res.status(401).end()
    let body
    try {
      body = JSON.parse(req.body)
    } catch {
      return res.status(400).end()
    }
    if (req.get('x-github-event') === 'installation' && ['deleted', 'suspend'].includes(body.action)) dropInstallation(body.installation.id)
    if (typeof body.repository?.full_name === 'string') wake(body.repository.full_name)
    res.status(204).end()
  })

  app.get(['/privacy', '/terms'], (req, res) => res.set('cache-control', 'no-cache').type('html').send(webFile(`${req.path.slice(1)}.html`)))

  app.use('/api', (req, res, next) => {
    if (crypto.timingSafeEqual(hash(req.get('authorization') ?? ''), hash(password))) {
      req.owner = req.admin = true
      return next()
    }
    req.session = sessionOf(req)
    if (!req.session) return res.status(401).json({ error: req.get('authorization') ? 'Wrong password.' : 'Log in first.' })
    req.owner = owners.includes(req.session.userId)
    req.admin = req.owner || config.admins.includes(req.session.userId)
    next()
  })

  const ownerOnly = (req, res, next) => req.owner ? next() : res.status(403).json({ error: 'Only the bot owners can do that.' })
  const configAccess = async (req, res, next) => {
    if (!req.admin && !await managesHome(req)) return res.status(403).json({ error: 'Only bot admins and people who manage the Codename Dev server can do that.' })
    if (oldConfig()) return res.status(503).json({ error: 'The bot is still starting, reload the page in a moment.' })
    next()
  }
  const ready = (req, res, next) => ctx.client?.isReady() ? next() : res.status(503).json({ error: 'The bot isn\'t connected to Discord.' })
  const guildAccess = async (req, res, next) => {
    req.guild = await managedGuild(req, req.params.id)
    if (!req.guild) return res.status(403).json({ error: 'You need Manage Server in a licensed server the bot is in.' })
    next()
  }
  const serverAccess = (req, res, next) => req.params.id === homeGuild ? res.status(400).json({ error: 'Codename Dev runs on the main bot settings, pick it at the top.' }) : guildAccess(req, res, next)

  app.get('/api/me', async (req, res) => res.json({
    owner: req.owner,
    admin: req.admin,
    config: req.admin || await managesHome(req),
    home: ctx.client?.guilds?.cache.get(homeGuild)?.name ?? null,
    homeId: homeGuild,
    icon: iconOf(ctx.client?.guilds?.cache.get(homeGuild)),
    name: req.session?.name ?? null,
    discord: !!req.session,
    canClaim: !!req.session && canClaim(req.session.userId),
    license: req.session ? spareLicense(req.session.userId) : null
  }))

  app.get('/api/servers', ready, async (req, res) => {
    const mine = req.session?.guilds ?? []
    const ids = (req.admin ? [...ctx.client.guilds.cache.keys()].filter(id => licensed(id) || mine.includes(id)) : mine).filter(id => id !== homeGuild)
    const guilds = (await Promise.all(ids.map(id => ownGuild(req, id)))).filter(Boolean)
    res.json(guilds.map(guild => ({ id: guild.id, name: guild.name, icon: iconOf(guild), licensed: licensed(guild.id), ends: until(guild.id) })).sort((a, b) => a.name.localeCompare(b.name)))
  })

  app.post('/api/claim', ready, express.json(), async (req, res) => {
    if (!req.session) return res.status(403).json({ error: 'Log in with Discord to claim a license.' })
    const { key, server } = req.body ?? {}
    if (typeof key !== 'string' || !key.trim()) return res.status(400).json({ error: 'Paste your license key first.' })
    if (server && !await ownGuild(req, server)) return res.status(403).json({ error: 'You need Manage Server in a server the bot is in.' })
    try {
      claimKey(key, req.session.userId, server || undefined)
    } catch (err) {
      return res.status(400).json({ error: err.message })
    }
    res.json({})
  })

  app.get('/api/config', configAccess, (req, res) => res.set('x-config-version', configVersion()).json(config))

  app.get('/api/discord', configAccess, ready, async (req, res) => {
    const info = discordInfo(req.admin ? null : configGuilds())
    const users = await Promise.all(config.admins.map(id => ctx.client.users.fetch(id).catch(() => null)))
    for (const user of users.filter(Boolean)) info.names[user.id] = `@${user.username} (user)`
    res.json(info)
  })

  app.post('/api/config', configAccess, express.json(), (req, res) => {
    if (req.get('x-config-version') !== configVersion()) return res.status(409).json({ error: 'The config changed since you loaded it (a command or a server saved something). Reload the page to get the latest, then redo your edits.' })
    const { channels, branches, ...rest } = req.body ?? {}
    const shape = Object.fromEntries(Object.entries(config).filter(([key]) => !['channels', 'branches'].includes(key)))
    const problem = check(shape, rest, 'config')
    if (problem) return res.status(400).json({ error: problem })
    if (!Object.hasOwn(codeModes, rest.diffs)) return res.status(400).json({ error: 'Code changes can be off, public or all.' })
    const locked = ['admins', 'allowedRoles'].filter(key => JSON.stringify(req.body[key]) !== JSON.stringify(config[key]))
    if (!req.admin && locked.length) return res.status(403).json({ error: `Only bot admins can change ${locked.join(' and ')}.` })
    const checkChannel = id => {
      if (!/^\d{17,20}$/.test(id)) throw new Error(`${id} isn't a channel ID.`)
    }
    try {
      const next = { ...rest, repos: readRepos(rest.repos), excludedRepos: readRepos(rest.excludedRepos), officialRepos: readRepos(rest.officialRepos), channels: cleanChannels(channels, checkChannel, readRepo), branches: cleanBranches(branches, readRepo) }
      const ordered = Object.fromEntries(Object.keys(config).map(key => [key, next[key]]))
      saveConfig(ordered)
      applyConfig(ordered)
    } catch (err) {
      return res.status(400).json({ error: err.message })
    }
    res.set('x-config-version', configVersion()).json(config)
  })

  app.get('/api/repos', configAccess, async (req, res) => {
    const lists = await Promise.all(config.repos.map(entry => entry.includes('/') ? [entry] : ownedRepos(entry).catch(() => [])))
    res.json([...new Set(lists.flat())])
  })

  app.post('/api/check', configAccess, express.json(), async (req, res) => {
    const name = repoName(String(req.body?.name ?? ''))
    if (!name) return res.json({ ok: false, text: 'That isn\'t a GitHub link, owner or owner/repo.' })
    try {
      if (!name.includes('/')) {
        const repos = await ownedRepos(name)
        return res.json({ ok: true, text: `Watches ${repos.length === 100 ? 'the first 100 repos' : `${repos.length} repo${repos.length === 1 ? '' : 's'}`} of ${name}.`, repos })
      }
      const info = await gh(`/repos/${name}`)
      res.json({ ok: true, text: `${info.full_name} works${info.private ? ', it\'s private' : ''}.` })
    } catch (err) {
      res.json({ ok: false, text: /^github 404 /.test(err.message) ? `GitHub can't find ${name}, or the bot's token can't see it.` : 'GitHub didn\'t answer, try again in a bit.' })
    }
  })

  app.get('/api/tracked', configAccess, (req, res) => {
    const others = req.admin ? Object.values(feeds).filter(feed => ctx.client?.guilds.cache.has(feed.guild)).flatMap(feed => trackedRepos(feed.repos, store.servers[feed.guild], ctx.client.guilds.cache.get(feed.guild))) : []
    res.json([...trackedRepos(homeRepos, store.repos), ...others])
  })

  app.get('/api/licenses', ownerOnly, async (req, res) => {
    const { servers, unused } = licenseList()
    const ids = [...servers.flatMap(server => server.licenses), ...unused].flatMap(({ by, buyer, redeemedBy }) => [by, buyer, redeemedBy]).filter(id => /^\d{17,20}$/.test(id))
    const users = await Promise.all([...new Set(ids)].map(id => Promise.resolve(ctx.client?.users?.fetch(id)).catch(() => null)))
    res.json({
      servers: servers.map(server => {
        const guild = ctx.client?.guilds.cache.get(server.id)
        return { ...server, name: guild?.name ?? null, icon: iconOf(guild), tickets: ticketsOf(server.id).map(({ id, subject, url }) => ({ id, subject, url })) }
      }),
      unused,
      names: Object.fromEntries(users.filter(Boolean).map(user => [user.id, `@${user.username}`]))
    })
  })

  app.post('/api/licenses', ownerOnly, express.json(), (req, res) => {
    const { days, count, note, buyer = '' } = req.body ?? {}
    if (!Number.isInteger(days) || days < 0 || days > 3650) return res.status(400).json({ error: 'Days has to be a whole number from 1 to 3650, or 0 for forever.' })
    if (!Number.isInteger(count) || count < 1 || count > 25) return res.status(400).json({ error: 'You can make 1 to 25 keys at a time.' })
    if (typeof note !== 'string' || note.length > 100) return res.status(400).json({ error: 'The note has to be text, 100 characters at most.' })
    if (typeof buyer !== 'string' || buyer.length > 100) return res.status(400).json({ error: 'Who paid has to be text, 100 characters at most.' })
    res.json({ keys: makeKeys(days, count, note.trim(), req.session?.userId ?? 'panel', buyer.trim()) })
  })

  app.patch('/api/licenses/:key', ownerOnly, express.json(), (req, res) => {
    const { note, buyer } = req.body ?? {}
    if ([note, buyer].some(text => typeof text !== 'string' || text.length > 100)) return res.status(400).json({ error: 'Both have to be text, 100 characters at most.' })
    if (!editLicenses(req.params.key, { note: note.trim(), buyer: buyer.trim() })) return res.status(404).json({ error: 'That license doesn\'t exist anymore.' })
    res.json({})
  })

  app.delete('/api/licenses/:target', ownerOnly, (req, res) => res.json({ deleted: revokeLicenses(req.params.target.trim()) }))

  app.get('/api/servers/:id', ready, serverAccess, (req, res) => res.json(serverInfo(req.guild)))

  const visibleRepos = async (token, app) => {
    const found = await gh(app ? '/installation/repositories?per_page=100' : '/user/repos?per_page=100&sort=pushed', token).catch(() => null)
    return (found?.repositories ?? found ?? []).map(repo => repo.full_name)
  }

  app.get('/api/servers/:id/repos', ready, serverAccess, async (req, res) => {
    const feed = feeds[req.guild.id]
    const token = connected(feed) ? await Promise.resolve(feedToken(feed)).catch(() => null) : null
    res.json(token ? await visibleRepos(token, feed.installation) : [])
  })

  app.post('/api/servers/:id/check', ready, serverAccess, express.json(), async (req, res) => {
    const feed = feeds[req.guild.id]
    const typed = String(req.body?.token ?? '').trim()
    const name = String(req.body?.name ?? '')
    const owner = repoName(name)
    try {
      const token = typed || (connected(feed) ? await feedToken(feed) : null)
      if (token && owner && !owner.includes('/')) {
        const [visible, open] = await Promise.all([visibleRepos(token, !typed && feed.installation), ownedRepos(owner, token).catch(() => [])])
        const repos = [...new Set([...visible.filter(repo => same(repo.split('/')[0], owner)), ...open])]
        return res.json({ ok: false, repos, text: repos.length ? `Pick one of ${owner}'s repos from the list, a server can have up to ${repoLimit}.` : `GitHub can't find any repos of ${owner}.` })
      }
      res.json({ ok: true, text: `${await findRepo(name, token)} works.` })
    } catch (err) {
      res.json({ ok: false, text: err.message })
    }
  })

  app.get('/api/servers/:id/tracked', ready, serverAccess, (req, res) => res.json(trackedRepos(feeds[req.guild.id]?.repos ?? [], store.servers[req.guild.id], req.guild).map(repo => ({ ...repo, server: null }))))

  const todoInfo = guild => {
    const todo = todoSettings(guild.id)
    return { todo: { ...todo, channel: guild.channels.cache.has(todo.channel) ? todo.channel : '', directors: todo.directors.filter(id => guild.roles.cache.has(id)) }, name: guild.name, channels: [...guildChannels(guild), ...guildRoles(guild)] }
  }

  app.get('/api/servers/:id/todo', ready, guildAccess, (req, res) => res.json(todoInfo(req.guild)))

  app.post('/api/servers/:id/todo', ready, guildAccess, express.json(), async (req, res) => {
    const problem = check({ on: false, channel: '', repo: '', directors: [''] }, req.body ?? {}, 'todo')
    if (problem) return res.status(400).json({ error: problem })
    const { on, channel, repo } = req.body
    const directors = [...new Set(req.body.directors.map(id => id.trim()).filter(Boolean))]
    if (on && !channel) return res.status(400).json({ error: 'Pick a channel for the todo list.' })
    if (channel && pickable[req.guild.channels.cache.get(channel)?.type] !== 'text') return res.status(400).json({ error: `${channel} isn't a text channel in ${req.guild.name}.` })
    const badRole = directors.find(id => !req.guild.roles.cache.has(id))
    if (badRole) return res.status(400).json({ error: `${badRole} isn't a role in ${req.guild.name}.` })
    try {
      await setupTodo(req.guild.id, { on, channel, repo: repo.trim(), directors })
      res.json(todoInfo(req.guild))
    } catch (err) {
      res.status(400).json({ error: err.code === 50013 || err.code === 50001 ? 'The bot can\'t post in that channel, check its permissions.' : err.message })
    }
  })

  app.post('/api/servers/:id/todo/check', ready, guildAccess, express.json(), async (req, res) => {
    const name = repoName(String(req.body?.name ?? ''))
    if (!name?.includes('/')) return res.json({ ok: false, text: 'Paste a repo link or use owner/repo.' })
    const opened = await openRepo(req.guild.id, name).catch(() => null)
    res.json(opened ? { ok: true, text: `${opened.info.full_name} works.` } : { ok: false, text: `The bot can't see ${name}. A private repo has to be one of this server's watched repos first.` })
  })

  app.post('/api/servers/:id/install', ready, serverAccess, (req, res) => {
    if (!appReady()) return res.status(400).json({ error: 'The GitHub App isn\'t set up on this bot yet, paste a token instead.' })
    res.json({ url: installUrl(begin({ kind: 'install', guild: req.guild.id, user: req.session?.userId ?? 'panel' })) })
  })

  app.post('/api/servers/:id', ready, serverAccess, express.json(), async (req, res) => {
    const { channels, branches, ...body } = req.body ?? {}
    const problem = check(serverShape, body, 'settings')
    if (problem) return res.status(400).json({ error: problem })
    const clean = ids => [...new Set(ids.map(id => id.trim()).filter(Boolean))]
    const words = list => clean(list).slice(0, 50).map(text => text.slice(0, 100))
    const threads = Object.entries(body.threads).map(([type, id]) => [type, id.trim()])
    const digest = { every: body.digest.every, channel: body.digest.channel.trim() }
    const releasePing = body.releasePing.trim()
    const typeOf = id => pickable[req.guild.channels.cache.get(id)?.type]
    const checkText = id => {
      if (typeOf(id) !== 'text') throw new Error(`${id} isn't a text channel in ${req.guild.name}.`)
    }
    const badForum = threads.find(([, id]) => id && typeOf(id) !== 'forum')
    if (badForum) return res.status(400).json({ error: `${badForum[1]} isn't a forum channel in ${req.guild.name}.` })
    if (releasePing && !req.guild.roles.cache.has(releasePing)) return res.status(400).json({ error: `${releasePing} isn't a role in ${req.guild.name}.` })
    if (!Object.hasOwn(codeModes, body.diffs)) return res.status(400).json({ error: 'Code changes can be off, public or all.' })
    if (!['', 'daily', 'weekly'].includes(digest.every)) return res.status(400).json({ error: 'The digest can be daily, weekly or off.' })
    if (digest.every && !digest.channel) return res.status(400).json({ error: 'Pick a channel for the digest.' })
    const names = clean(body.repos)
    if (names.length > repoLimit) return res.status(400).json({ error: `A server can watch up to ${repoLimit} repos.` })

    const feed = feedOf(req.guild.id)
    const typed = body.token.trim()
    const ownRepo = text => feed.repos.find(repo => same(repo, repoName(text) ?? ''))
    let picked
    try {
      if (digest.channel) checkText(digest.channel)
      cleanChannels(channels, checkText, ownRepo)
      cleanBranches(branches, ownRepo)
      const login = typed ? await tokenLogin(typed) : feed.login
      const token = typed || (connected(feed) ? await feedToken(feed) : null)
      const repos = []
      for (const name of names) repos.push(await findRepo(name, token))
      if (typed) Object.assign(feed, { token: typed, installation: null, login })
      setRepos(feed, [...new Map(repos.map(name => [name.toLowerCase(), name])).values()])
      picked = { channels: cleanChannels(channels, checkText, ownRepo), branches: cleanBranches(branches, ownRepo) }
    } catch (err) {
      return res.status(400).json({ error: err.message })
    }
    const added = {}
    for (const [type, id] of threads) {
      if (!id) delete feed.forums[type]
      else if (feed.forums[type]?.channel !== id) feed.forums[type] = added[type] = { channel: id, tags: Object.fromEntries(forumKinds[type].map(name => [name, ''])), labels: {} }
    }
    if (digest.every && (digest.every !== feed.digest.every || digest.channel !== feed.digest.channel)) startDigest(feed.guild)
    Object.assign(feed, {
      ...picked,
      builds: words(body.builds),
      diffs: body.diffs,
      ignoreBots: body.ignoreBots,
      ignoreUsers: words(body.ignoreUsers).map(name => name.replace(/^@/, '')),
      skipWords: words(body.skipWords),
      ignoreLabels: words(body.ignoreLabels),
      releasePing,
      digest,
      previews: body.previews
    })
    saveFeeds()
    if (Object.keys(added).length && connected(feed)) {
      await prepareForums(added, feed.repos, await feedToken(feed)).catch(err => console.log(`forum tags failed for ${feed.guild}: ${err.message}`))
      ctx.backfills.add(feed.guild)
      saveFeeds()
    }
    res.json(serverInfo(req.guild))
  })

  app.get(['/', '/index.html'], (req, res) => {
    const html = webFile('index.html').toString().replace(/(stylesheet\.css|script\.js)"/g, (_, name) => `${name}?v=${hash(webFile(name)).toString('hex').slice(0, 10)}"`)
    res.set('cache-control', 'no-cache').type('html').send(html)
  })

  app.use(express.static(webDir))
  app.use((err, req, res, next) => res.status(err.status ?? 500).json({ error: err.message }))

  const port = process.env.SERVER_PORT || 3000
  app.listen(port, err => console.log(err ? `config panel failed: ${err.message}` : `config panel on port ${port}`))
}
