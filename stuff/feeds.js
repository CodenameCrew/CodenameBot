import { SlashCommandBuilder, ChannelType, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js'
import { store, save } from './config.js'
import { ctx } from './ctx.js'
import { gh, limitedUntil } from './github.js'
import { licensed } from './licenses.js'
import { load, persist, migrate } from './db.js'
import { appReady, begin, installUrl, installationToken, cachedToken } from './app.js'
import { prepareForums } from './forums.js'
import { kinds, addRoute, removeRoute, dropRepos, describeChannels, fromRoutes, repoName } from './routes.js'

export const repoLimit = 5
export const codeModes = { '': 'Off', public: 'Public repos', all: 'Every repo' }
export const forumKinds = { Issues: ['Closed'], 'Pull requests': ['Accepted/Merged', 'Rejected'] }
export const failing = new Map()
const blank = () => ({
  token: null, installation: null, login: null, repos: [], channels: {}, branches: {}, builds: [], forums: {},
  previews: true, diffs: 'public', ignoreBots: false, ignoreUsers: [], skipWords: [], ignoreLabels: [], releasePing: '', digest: { every: '', channel: '' }
})

migrate(new URL('../feeds.json', import.meta.url), old => persist('feeds', old))
export const feeds = load('feeds')

function upgrade(guild, { routes, commitChannels, noComments, ...feed }) {
  if (!Array.isArray(feed.channels)) return feed
  const repos = feed.repos ?? []
  return {
    ...feed,
    channels: fromRoutes({ repos, channels: feed.channels, commitChannels, routes: { commits: [], pulls: [], comments: [], ...routes }, noCommentGuilds: noComments ? [guild] : [] }, () => guild),
    branches: feed.branches?.length ? Object.fromEntries(repos.map(repo => [repo, feed.branches])) : {}
  }
}

for (const [guild, feed] of Object.entries(feeds)) feeds[guild] = { ...blank(), ...upgrade(guild, feed), guild, digest: { ...blank().digest, ...feed.digest } }

const access = 'give it read-only access to Contents, Issues and Pull requests'
const reasons = {
  app: 'the GitHub App was removed or can\'t see it anymore. Install it again with /github install.',
  401: 'GitHub doesn\'t accept the token anymore, it probably expired. Set a new one.',
  403: `the token isn't allowed to read it. On GitHub, edit the token and ${access}.`,
  404: 'the token can\'t see it anymore. Check that the repo still exists and the token can read it.'
}

export const explain = error => reasons[error === 'app not installed' ? 'app' : error.match(/^github (\d+) /)?.[1]] ?? 'checking it failed, the bot keeps retrying.'

export function problems(feed) {
  const found = {}
  for (const repo of feed?.repos ?? []) {
    const error = failing.get(`${feed.guild} ${repo}`)
    if (error) found[repo] = explain(error)
  }
  return found
}

const clearProblems = guild => {
  for (const key of failing.keys()) if (key.startsWith(`${guild} `)) failing.delete(key)
}

export function saveFeeds() {
  persist('feeds', feeds)
}

export const feedOf = guild => feeds[guild] ??= { ...blank(), guild }
export const connected = feed => !!(feed?.token || feed?.installation)
export const feedToken = feed => feed.installation ? installationToken(feed.installation) : feed.token
const limited = feed => {
  const token = feed.installation ? cachedToken(feed.installation) : feed.token
  return !!token && limitedUntil(token) > Date.now()
}
export const activeFeeds = () => Object.values(feeds).filter(feed => connected(feed) && feed.repos.length && !limited(feed) && licensed(feed.guild) && ctx.client?.guilds.cache.has(feed.guild))

export function forgetFeed(guild) {
  if (!feeds[guild]) return false
  delete feeds[guild]
  delete store.servers[guild]
  delete store.digests?.[guild]
  clearProblems(guild)
  saveFeeds()
  save()
  return true
}

export function setRepos(feed, repos) {
  const keep = repos.map(name => name.toLowerCase())
  const states = store.servers[feed.guild] ?? {}
  for (const name of Object.keys(states)) if (!keep.includes(name.toLowerCase())) delete states[name]
  for (const name of Object.keys(feed.branches)) if (!keep.includes(name.toLowerCase())) delete feed.branches[name]
  dropRepos(feed.channels, name => keep.includes(name.toLowerCase()))
  feed.repos = repos
  clearProblems(feed.guild)
  save()
}

export function trackIn(feed, repo, channel) {
  if (!ownRepo(feed, repo)) {
    if (feed.repos.length >= repoLimit) throw new Error(`a server can watch up to ${repoLimit} repos, remove one with \`/github repo remove\` first.`)
    setRepos(feed, [...feed.repos, repo])
  }
  for (const kind of ['commits', 'pulls']) addRoute(feed.channels, channel, kind, repo)
  saveFeeds()
}

export async function linkInstallation({ guild, repo, channel }, installation) {
  const feed = feedOf(guild)
  feed.installation = installation.id
  feed.token = null
  feed.login = installation.account.login
  saveFeeds()
  if (repo) trackIn(feed, await findRepo(repo, await installationToken(installation.id)), channel)
  else if (!feed.repos.length) {
    const { repositories } = await gh('/installation/repositories?per_page=100', await installationToken(installation.id))
    setRepos(feed, repositories.slice(0, repoLimit).map(repo => repo.full_name))
  }
  clearProblems(guild)
  saveFeeds()
  return feed
}

export function dropInstallation(id) {
  for (const feed of Object.values(feeds)) {
    if (String(feed.installation) !== String(id)) continue
    feed.installation = null
    feed.login = null
  }
  saveFeeds()
}

export async function tokenLogin(token) {
  if (!/^[\w-]{20,255}$/.test(token)) throw new Error('That doesn\'t look like a GitHub token.')
  const user = await gh('/user', token).catch(() => null)
  if (!user) throw new Error('GitHub didn\'t accept that token. Check that it\'s copied right and hasn\'t expired.')
  return user.login
}

export async function findRepo(name, token) {
  if (!token) throw new Error('Connect GitHub first, with the GitHub App or a token.')
  const repo = repoName(name)
  if (!repo?.includes('/')) throw new Error(`Use owner/repo, like CodenameCrew/CodenameEngine, not "${name}".`)
  const info = await gh(`/repos/${repo}`, token).catch(() => null)
  if (!info) throw new Error(`GitHub can't see ${repo} with this server's connection. Check the name, and that the app or token has access to that repo.`)
  const blocked = []
  for (const [what, path] of [['Contents', 'branches'], ['Issues', 'issues'], ['Pull requests', 'pulls']]) {
    const error = await gh(`/repos/${info.full_name}/${path}?per_page=1`, token).then(() => null, err => err)
    if (error?.message.startsWith('github 403 ') && limitedUntil(token) <= Date.now()) blocked.push(what)
  }
  if (blocked.length) throw new Error(`The token can see ${info.full_name} but isn't allowed to read its ${blocked.join(', ')}. On GitHub, edit the token and ${access}.`)
  return info.full_name
}

export function startDigest(guild) {
  (store.digests ??= {})[guild] = Date.now()
  save()
}

const channelOption = o => o.setName('channel').setDescription('Defaults to this channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
const typeOption = o => o.setName('type').setDescription('Only this kind of update, defaults to everything').addChoices(...Object.entries(kinds).map(([value, name]) => ({ name, value })))
const repoOption = o => o.setName('repo').setDescription('Only this repo, defaults to all of them').setAutocomplete(true)
export const githubCommand = new SlashCommandBuilder().setName('github').setDescription('Post updates from your own GitHub repos in this server').setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand(sub => sub.setName('install').setDescription('Connect your repos with the GitHub App, no token needed'))
  .addSubcommand(sub => sub.setName('token').setDescription('Use a GitHub token instead of the app').addStringOption(o => o.setName('token').setDescription('A GitHub token that can read your repos').setRequired(true)))
  .addSubcommandGroup(group => group.setName('repo').setDescription('Choose which of your repos get watched')
    .addSubcommand(sub => sub.setName('add').setDescription('Watch a repo').addStringOption(o => o.setName('repo').setDescription('owner/repo').setRequired(true)))
    .addSubcommand(sub => sub.setName('remove').setDescription('Stop watching a repo').addStringOption(o => o.setName('repo').setDescription('owner/repo').setRequired(true).setAutocomplete(true))))
  .addSubcommandGroup(group => group.setName('channel').setDescription('Choose where your repo updates are posted')
    .addSubcommand(sub => sub.setName('add').setDescription('Post your repo updates in a channel').addChannelOption(channelOption).addStringOption(typeOption).addStringOption(repoOption))
    .addSubcommand(sub => sub.setName('remove').setDescription('Stop posting your repo updates in a channel').addChannelOption(channelOption).addStringOption(typeOption).addStringOption(repoOption)))
  .addSubcommandGroup(group => group.setName('build').setDescription('Choose which workflows show their result under commits')
    .addSubcommand(sub => sub.setName('add').setDescription('Show a workflow under commits').addStringOption(o => o.setName('name').setDescription('The exact workflow name from GitHub Actions').setRequired(true)))
    .addSubcommand(sub => sub.setName('remove').setDescription('Stop showing a workflow under commits').addStringOption(o => o.setName('name').setDescription('The workflow name').setRequired(true))))
  .addSubcommand(sub => sub.setName('branches').setDescription('Only watch some branches').addStringOption(o => o.setName('names').setDescription('Branch names split by commas, leave empty to watch every branch')).addStringOption(repoOption))
  .addSubcommand(sub => sub.setName('forum').setDescription('Make a forum thread for each pull request or issue').addStringOption(o => o.setName('type').setDescription('Thread type').setRequired(true).addChoices(...Object.keys(forumKinds).map(name => ({ name, value: name })))).addChannelOption(o => o.setName('channel').setDescription('The forum channel, leave empty to stop making threads').addChannelTypes(ChannelType.GuildForum)))
  .addSubcommand(sub => sub.setName('ignore').setDescription('Hide or show again updates from bots, people, words or labels')
    .addStringOption(o => o.setName('type').setDescription('What to hide').setRequired(true).addChoices({ name: 'Bots like dependabot', value: 'bots' }, { name: 'A GitHub user', value: 'user' }, { name: 'Commits with a word', value: 'word' }, { name: 'A label', value: 'label' }))
    .addStringOption(o => o.setName('value').setDescription('The user, word or label')))
  .addSubcommand(sub => sub.setName('ping').setDescription('Ping a role when a release comes out').addRoleOption(o => o.setName('role').setDescription('Leave empty to stop pinging')))
  .addSubcommand(sub => sub.setName('digest').setDescription('Post a summary with review reminders').addStringOption(o => o.setName('every').setDescription('How often').setRequired(true).addChoices({ name: 'Every day', value: 'daily' }, { name: 'Every week', value: 'weekly' }, { name: 'Off', value: 'off' })).addChannelOption(channelOption))
  .addSubcommand(sub => sub.setName('previews').setDescription('Turn GitHub links posted in chat into cards').addBooleanOption(o => o.setName('on').setDescription('On or off').setRequired(true)))
  .addSubcommand(sub => sub.setName('diffs').setDescription('Show code changes in commits and pull requests').addStringOption(o => o.setName('show').setDescription('Which repos').setRequired(true).addChoices(...Object.entries(codeModes).map(([value, name]) => ({ name, value: value || 'off' })))))
  .addSubcommand(sub => sub.setName('list').setDescription('Show this server\'s GitHub settings'))
  .addSubcommand(sub => sub.setName('forget').setDescription('Delete this server\'s connection, repos and channels'))

export function install(interaction, then = {}) {
  if (!appReady()) return 'The GitHub App isn\'t set up on this bot yet, use `/github token` instead.'
  const url = installUrl(begin({ kind: 'install', guild: interaction.guildId, user: interaction.user.id, ...then }))
  return {
    content: `Install the GitHub App on ${then.repo ? `\`${then.repo}\` and it gets set up here` : 'the repos you want this server to watch'}. The button works once, for 10 minutes.`,
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Install the GitHub App').setURL(url))]
  }
}

export const canSend = (channel, interaction) => channel.permissionsFor(interaction.client.user)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]) ? '' : ' I can\'t see or send messages there yet, check my permissions.'
const ownRepo = (feed, name) => feed.repos.find(repo => repo.toLowerCase() === name.toLowerCase())

function settingsList(feed) {
  const lines = describeChannels(feed.channels)
  const branches = Object.entries(feed.branches).map(([repo, names]) => `- \`${repo}\`: ${names.map(name => `\`${name}\``).join(', ')}`)
  const hidden = [feed.ignoreBots && 'bots', ...feed.ignoreUsers.map(name => `@${name}`), ...feed.skipWords.map(word => `commits with "${word}"`), ...feed.ignoreLabels.map(label => `label "${label}"`)].filter(Boolean)
  const forums = Object.entries(feed.forums).map(([type, forum]) => `${type} in <#${forum.channel}>`)
  const broken = Object.entries(problems(feed)).map(([repo, text]) => `- \`${repo}\`: ${text}`)
  return [
    `GitHub: ${feed.installation ? `app installed on @${feed.login}` : feed.token ? `token from @${feed.login}` : 'not connected, use `/github install`'}`,
    `Repos (${feed.repos.length}/${repoLimit}): ${feed.repos.map(repo => `\`${repo}\``).join(', ') || 'none, use `/github repo add`'}`,
    lines.length ? `Channels:\n${lines.join('\n')}` : 'Channels: none, use `/github channel add`',
    ...(branches.length ? [`Only these branches:\n${branches.join('\n')}`] : []),
    ...(feed.builds.length ? [`Builds under commits: ${feed.builds.join(', ')}`] : []),
    ...(forums.length ? [`Threads: ${forums.join(', ')}`] : []),
    ...(hidden.length ? [`Hidden: ${hidden.join(', ')}`] : []),
    ...(feed.releasePing ? [`Release ping: <@&${feed.releasePing}>`] : []),
    ...(feed.digest.every ? [`Digest: ${feed.digest.every} in <#${feed.digest.channel}>`] : []),
    `Link previews: ${feed.previews ? 'on' : 'off'}`,
    `Code changes: ${codeModes[feed.diffs].toLowerCase()}`,
    ...(broken.length ? [`Problems:\n${broken.join('\n')}`] : [])
  ].join('\n').slice(0, 2000)
}

export async function github(interaction) {
  const group = interaction.options.getSubcommandGroup(false)
  const sub = interaction.options.getSubcommand()
  if (sub === 'forget') return forgetFeed(interaction.guildId) ? 'Deleted this server\'s connection, repos and channels. If you used a token and don\'t need it anymore, delete it on GitHub too.' : 'This server has nothing saved.'
  if (sub === 'install') return install(interaction)
  const feed = feedOf(interaction.guildId)
  const done = text => {
    saveFeeds()
    return text
  }

  if (sub === 'token') {
    const token = interaction.options.getString('token').trim()
    feed.login = await tokenLogin(token)
    feed.token = token
    feed.installation = null
    clearProblems(feed.guild)
    return done(`Saved the token from @${feed.login}.${feed.repos.length ? '' : ' Now add a repo with `/github repo add`.'}`)
  }

  if (group === 'repo') {
    const name = interaction.options.getString('repo').trim()
    if (sub === 'remove') {
      const left = feed.repos.filter(repo => repo.toLowerCase() !== name.toLowerCase())
      if (left.length === feed.repos.length) return `\`${name}\` isn't in the list.`
      setRepos(feed, left)
      return done(`Stopped watching \`${name}\`.`)
    }
    if (!connected(feed)) return 'Connect GitHub first with `/github install`, or use `/github token`.'
    if (feed.repos.length >= repoLimit) return `A server can watch up to ${repoLimit} repos, remove one first.`
    const repo = await findRepo(name, await feedToken(feed))
    if (ownRepo(feed, repo)) return `\`${repo}\` is already in the list.`
    setRepos(feed, [...feed.repos, repo])
    return done(`Watching \`${repo}\`, new activity gets posted from now on.${Object.keys(feed.channels).length ? '' : ' Pick a channel with `/github channel add`.'}`)
  }

  if (group === 'channel') {
    const channel = interaction.options.getChannel('channel') ?? interaction.channel
    const kind = interaction.options.getString('type')
    const only = interaction.options.getString('repo')?.trim()
    const repo = only ? ownRepo(feed, only) : undefined
    if (only && !repo) return `\`${only}\` isn't one of this server's repos.`
    const what = `${kind ? kinds[kind] : 'Updates'} from ${repo ? `\`${repo}\`` : 'your repos'}`
    if (sub === 'add') {
      addRoute(feed.channels, channel.id, kind, repo)
      return done(`${what} will be posted in ${channel}.${canSend(channel, interaction)}`)
    }
    removeRoute(feed.channels, channel.id, kind, repo)
    return done(`${what} won't be posted in ${channel} anymore.`)
  }

  if (group === 'build') {
    const name = interaction.options.getString('name').trim()
    const index = feed.builds.findIndex(known => known.toLowerCase() === name.toLowerCase())
    if (sub === 'add') {
      if (index !== -1) return `${name} is already shown under commits.`
      feed.builds.push(name)
      return done(`Commits now show how ${name} went. Its runs don't get their own messages anymore.`)
    }
    if (index === -1) return `${name} isn't shown under commits.`
    feed.builds.splice(index, 1)
    return done(`Commits don't show ${name} anymore.`)
  }

  if (sub === 'branches') {
    const names = [...new Set((interaction.options.getString('names') ?? '').split(',').map(name => name.trim()).filter(Boolean))]
    const only = interaction.options.getString('repo')?.trim()
    const repo = only ? ownRepo(feed, only) : undefined
    if (only && !repo) return `\`${only}\` isn't one of this server's repos.`
    if (!feed.repos.length) return 'Add a repo first with `/github repo add`.'
    for (const name of repo ? [repo] : feed.repos) {
      if (names.length) feed.branches[name] = names
      else delete feed.branches[name]
    }
    return done(`Watching ${names.length ? `only ${names.map(name => `\`${name}\``).join(', ')}` : 'every branch'} of ${repo ? `\`${repo}\`` : 'your repos'}.`)
  }

  if (sub === 'forum') {
    const type = interaction.options.getString('type')
    const channel = interaction.options.getChannel('channel')
    if (!channel) {
      delete feed.forums[type]
      return done(`${type} threads won't be made anymore.`)
    }
    feed.forums[type] = { channel: channel.id, tags: Object.fromEntries(forumKinds[type].map(name => [name, ''])), labels: {} }
    const { lines } = connected(feed) ? await prepareForums({ [type]: feed.forums[type] }, feed.repos, await feedToken(feed)) : { lines: [] }
    ctx.backfills.add(feed.guild)
    return done(`${type} threads will be made in ${channel}, open ones on the next check.\n${lines.join('\n')}`)
  }

  if (sub === 'ignore') {
    const type = interaction.options.getString('type')
    if (type === 'bots') {
      feed.ignoreBots = !feed.ignoreBots
      return done(feed.ignoreBots ? 'Updates from bots like dependabot are hidden now.' : 'Updates from bots are shown again.')
    }
    const value = interaction.options.getString('value')?.trim().replace(/^@/, '')
    if (!value) return 'Say which one with the `value` option.'
    const list = feed[{ user: 'ignoreUsers', word: 'skipWords', label: 'ignoreLabels' }[type]]
    const index = list.findIndex(item => item.toLowerCase() === value.toLowerCase())
    if (index === -1) list.push(value)
    else list.splice(index, 1)
    const what = { user: `Updates from @${value}`, word: `Commits with "${value}"`, label: `Issues and pull requests labeled "${value}"` }[type]
    return done(`${what} ${index === -1 ? 'are hidden now' : 'are shown again'}.`)
  }

  if (sub === 'ping') {
    const role = interaction.options.getRole('role')
    feed.releasePing = role?.id ?? ''
    return done(role ? `${role} gets pinged for new releases.` : 'Releases don\'t ping anyone now.')
  }

  if (sub === 'digest') {
    const every = interaction.options.getString('every')
    const channel = interaction.options.getChannel('channel') ?? interaction.channel
    if (every === 'off') {
      feed.digest = { every: '', channel: '' }
      return done('No more digests.')
    }
    feed.digest = { every, channel: channel.id }
    startDigest(feed.guild)
    return done(`A ${every} digest will be posted in ${channel}, the first one ${every === 'daily' ? 'tomorrow' : 'in a week'}.${canSend(channel, interaction)}`)
  }

  if (sub === 'previews') {
    feed.previews = interaction.options.getBoolean('on')
    return done(feed.previews ? 'GitHub links posted here get a card.' : 'GitHub links posted here are left alone.')
  }

  if (sub === 'diffs') {
    const mode = interaction.options.getString('show')
    feed.diffs = mode === 'off' ? '' : mode
    return done({ '': 'Code changes aren\'t shown anymore.', public: 'Code changes are shown for public repos.', all: 'Code changes are shown for every repo, private ones too. Everyone who can see the channel can read them.' }[feed.diffs])
  }

  return settingsList(feed)
}
