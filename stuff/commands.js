import { SlashCommandBuilder, ChannelType, PermissionFlagsBits, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js'
import { config, allowedRoles, saveConfig, panelUrl, inviteUrl, store } from './config.js'
import { ctx } from './ctx.js'
import { gh } from './github.js'
import { commitLine } from './format.js'
import { baseCard } from './messages.js'
import { watched } from './poll.js'
import { systemInfo } from './system.js'
import { settingsHandlers } from './settings.js'
import { owners, licensed, licenseStatus, license } from './licenses.js'
import { feeds, github, connected, feedToken, canSend } from './feeds.js'
import { prepareForums } from './forums.js'
import { link } from './app.js'
import { lookup } from './previews.js'
import { guildRepos } from './access.js'
import { kinds, forks, addRoute, removeRoute, channelsFor, describeChannels, repoName, repoLabel } from './routes.js'
import { track } from './track.js'
import { showDiff } from './diff.js'
import { support, ticketAction } from './tickets.js'
import { todo, suggestTodo, todoAction } from './todo.js'

const channelOption = option => option.setName('channel').setDescription('Defaults to this channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
const typeOption = option => option.setName('type').setDescription('Only this kind of update, defaults to everything').addChoices(...Object.entries(kinds).map(([value, name]) => ({ name, value })))
const repoOption = option => option.setName('repo').setDescription('Only this repo or owner, defaults to every repo').setAutocomplete(true)
export const feedCommand = new SlashCommandBuilder().setName('feed').setDescription('Choose where GitHub updates are posted').addSubcommand(sub => sub.setName('add').setDescription('Post GitHub updates in a channel').addChannelOption(channelOption).addStringOption(typeOption).addStringOption(repoOption)).addSubcommand(sub => sub.setName('remove').setDescription('Stop posting GitHub updates in a channel').addChannelOption(channelOption).addStringOption(typeOption).addStringOption(repoOption)).addSubcommand(sub => sub.setName('list').setDescription('Show the channels that get GitHub updates'))
export const systemInfoCommand = new SlashCommandBuilder().setName('systeminfo').setDescription('Show the host, its location and current usage')
export const inviteCommand = new SlashCommandBuilder().setName('invite').setDescription('Get a link to add the bot to your server')
export const setupCommand = new SlashCommandBuilder().setName('setup').setDescription('Set up the thread forums and repo commit channels').addSubcommand(sub => sub.setName('forums').setDescription('Create forum tags for GitHub labels and threads for open pull requests')).addSubcommand(sub => sub.setName('commits').setDescription('Post older commits in each repo\'s commit channel').addIntegerOption(o => o.setName('months').setDescription('How far back to go, defaults to 6').setMinValue(1).setMaxValue(120)).addStringOption(o => o.setName('repo').setDescription('Only this repo or owner, defaults to every repo with a commit channel').setAutocomplete(true)))

const postingHistory = new Set()

function setup(interaction, staff) {
  if (interaction.options.getSubcommand() === 'commits') return setupCommits(interaction, staff)
  return staff ? setupForums() : 'Only the bot staff can set up the forums.'
}

const uniqueRepos = names => [...new Map(names.map(name => [name.toLowerCase(), name])).values()]
const routedNames = id => Object.keys(config.channels[id]).filter(name => !name.startsWith('*'))
const setRepos = () => Object.keys(config.channels).flatMap(routedNames).filter(name => name.includes('/'))
const ownChannels = repo => channelsFor(config.channels, 'commits', repo).filter(id => routedNames(id).some(name => [repo, repo.split('/')[0]].some(part => part.toLowerCase() === name.toLowerCase())))

async function setupCommits(interaction, staff) {
  const months = interaction.options.getInteger('months') ?? 6
  const only = interaction.options.getString('repo')?.trim()
  const since = new Date()
  since.setMonth(since.getMonth() - months)

  const matches = name => [name, name.split('/')[0]].some(part => part.toLowerCase() === only.toLowerCase())
  const feed = feeds[interaction.guildId]
  const own = feed?.repos.length && connected(feed)
  const token = own ? await feedToken(feed) : undefined
  const targets = {}
  if (own) {
    const names = feed.repos.filter(name => !only || matches(name))
    if (!names.length) return `\`${only}\` isn't one of this server's repos. Add it with \`/github repo add\` first.`
    for (const repo of names) for (const channelId of channelsFor(feed.channels, 'commits', repo)) (targets[channelId] ??= []).push(repo)
    if (!Object.keys(targets).length) return 'This server has no channel for commits yet, so there\'s nothing to post. Add one with `/github channel add` first.'
  } else {
    if (!staff) return 'This server has no repos yet. Connect GitHub and add repos with `/github` first.'
    const names = only?.includes('/') ? [only] : uniqueRepos([...await watched(), ...setRepos()]).filter(name => !only || matches(name))
    for (const repo of names) for (const channelId of ownChannels(repo)) (targets[channelId] ??= []).push(repo)
    if (!Object.keys(targets).length) return `${only ? `\`${only}\` has no commit channel set` : 'No repos have a commit channel set'}, so there's nothing to post. Add the repo to a channel on the panel or with \`/feed add\` first, channels that get every repo don't count.`
  }

  const lines = []
  for (const [channelId, repos] of Object.entries(targets)) {
    if (postingHistory.has(channelId)) {
      lines.push(`- <#${channelId}>: still posting from last time, wait for it to finish`)
      continue
    }
    try {
      const channel = await ctx.client.channels.fetch(channelId)
      if (!channel.isTextBased()) throw new Error(`${channel} isn't a text channel`)
      const history = []
      for (const repo of repos) {
        const info = await gh(`/repos/${repo}`, token)
        if (new Date(info.pushed_at) < since) continue
        const commits = []
        for (let page = 1; ; page++) {
          const batch = await gh(`/repos/${repo}/commits?sha=${encodeURIComponent(info.default_branch)}&since=${since.toISOString()}&per_page=100&page=${page}`, token)
          commits.push(...batch)
          if (batch.length < 100) break
        }
        if (commits.length) history.push({ info, commits: commits.reverse() })
      }
      const count = history.reduce((sum, { commits }) => sum + commits.length, 0)
      if (!count) {
        lines.push(`- ${channel}: no commits in the last ${months} month(s) from ${repos.join(', ')}`)
        continue
      }
      postingHistory.add(channelId)
      postHistory(channel, history).finally(() => postingHistory.delete(channelId))
      lines.push(`- ${channel}: ${count} commit(s) from ${history.map(({ info }) => info.name).join(', ')}`)
    } catch (err) {
      lines.push(`- <#${channelId}>: failed, ${err.message}`)
    }
  }
  return `Posting commits from the last ${months} month(s), oldest first. It runs in the background and can take a while.\n${lines.join('\n')}`.slice(0, 2000)
}

async function postHistory(channel, history) {
  for (const { info, commits } of history) {
    try {
      for (let i = 0; i < commits.length; i += 5) {
        const chunk = commits.slice(i, i + 5)
        const latest = chunk.at(-1)
        const who = [...new Set(chunk.map(c => c.author?.login ?? c.commit.author.name))].join(', ')
        const card = baseCard({
          avatar: latest.author?.avatar_url ?? info.owner.avatar_url,
          header: `*${who} committed*\n## \`${info.name}/${info.default_branch}\`\n**${chunk.length} commit${chunk.length === 1 ? '' : 's'}**`,
          blocks: chunk.map(commit => commitLine(commit))
        })
        await channel.send({ components: [card], flags: MessageFlags.IsComponentsV2 })
      }
      console.log(`posted ${commits.length} older commit(s) from ${info.full_name}`)
    } catch (err) {
      console.log(`commit history failed for ${info.full_name}: ${err.message}`)
    }
  }
}

async function setupForums() {
  const { lines, labels } = await prepareForums(config.forums, await watched())
  saveConfig()
  ctx.backfill = true
  return `Found ${labels} label(s).\n${lines.join('\n') || 'No forums in config.json.'}\nThreads for open pull requests are created on the next poll.`
}

function feed(interaction) {
  const sub = interaction.options.getSubcommand()
  const channel = interaction.options.getChannel('channel') ?? interaction.channel
  if (sub === 'list') {
    const lines = describeChannels(config.channels)
    return lines.length ? `GitHub updates are posted in:\n${lines.join('\n')}`.slice(0, 2000) : 'No channels set, use `/feed add`.'
  }
  const kind = interaction.options.getString('type')
  const typed = interaction.options.getString('repo')?.trim()
  const repo = !typed || typed === forks ? typed || undefined : repoName(typed)
  if (repo === null) return 'Use a GitHub link, `owner/repo` or just an owner.'
  const what = `${kind ? kinds[kind] : 'Updates'} from ${repoLabel(repo ?? '*')}`
  if (sub === 'add') {
    addRoute(config.channels, channel.id, kind, repo)
    return `${what} will be posted in ${channel}.${canSend(channel, interaction)}`
  }
  removeRoute(config.channels, channel.id, kind, repo)
  return `${what} won't be posted in ${channel} anymore.`
}

function invite(interaction) {
  const url = process.env.PANEL_PASSWORD ? `${panelUrl}/invite` : inviteUrl(interaction.client.application.id)
  return {
    content: 'Add the bot to your server, then claim your license key on the panel or with `/license redeem`. The panel walks you through the rest, or run `/track` with the link of your repo in the channel you want its updates in. Everything else is under `/github`.',
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Add to server').setURL(url),
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open the panel').setURL(panelUrl)
    )]
  }
}

const isAdmin = interaction => owners.includes(interaction.user.id) || config.admins.includes(interaction.user.id)
const isStaff = interaction => isAdmin(interaction) || (interaction.inCachedGuild() && interaction.member.roles.cache.hasAny(...allowedRoles))

async function handleComponent(interaction) {
  const type = interaction.customId.split(':')[0]
  const action = { diff: showDiff, todo: todoAction, ticket: ticketAction }[type]
  if (!action) return
  try {
    if (type !== 'ticket' && !licensed(interaction.guildId)) return await interaction.reply({ content: licenseStatus(interaction.guildId), flags: MessageFlags.Ephemeral })
    await action(interaction, isStaff(interaction))
  } catch (err) {
    console.log(`${interaction.customId} failed: ${err.message}`)
    const content = `That didn't work: ${/^github 404 /.test(err.message) ? 'GitHub can\'t find it, or it\'s in a repo this server can\'t see.' : err.message}`
    const send = interaction.deferred && !interaction.replied ? interaction.editReply({ content }) : interaction.replied ? interaction.followUp({ content, flags: MessageFlags.Ephemeral }) : interaction.reply({ content, flags: MessageFlags.Ephemeral })
    await send.catch(() => {})
  }
}

function suggestFeed(interaction) {
  const typed = interaction.options.getFocused().toLowerCase()
  const names = isStaff(interaction) ? uniqueRepos([...config.repos, ...Object.keys(store.repos)]) : []
  return interaction.respond([{ name: 'All forks', value: forks }, ...names.map(name => ({ name, value: name }))].filter(({ name }) => name.toLowerCase().includes(typed)).slice(0, 25)).catch(() => {})
}

export async function handleCommand(interaction) {
  if (interaction.customId) return handleComponent(interaction)
  if (interaction.isAutocomplete() && interaction.commandName === 'todo') return suggestTodo(interaction)
  if (interaction.isAutocomplete() && interaction.commandName === 'feed') return suggestFeed(interaction)
  if (interaction.isAutocomplete() && ['setup', 'github', 'lookup'].includes(interaction.commandName)) {
    const typed = interaction.options.getFocused().toLowerCase()
    const mine = feeds[interaction.guildId]?.repos ?? []
    const names = interaction.commandName === 'lookup' ? guildRepos(interaction.guildId) : interaction.commandName === 'setup' && !mine.length ? uniqueRepos([...Object.keys(store.repos), ...setRepos()]).filter(name => ownChannels(name).length) : interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ? mine : []
    return interaction.respond(names.filter(name => name.toLowerCase().includes(typed)).slice(0, 25).map(name => ({ name, value: name }))).catch(() => {})
  }
  if (!interaction.isChatInputCommand() || !(['feed', 'setup', 'systeminfo', 'license', 'invite', 'github', 'lookup', 'link', 'track', 'support', 'todo'].includes(interaction.commandName) || settingsHandlers[interaction.commandName])) return
  if (interaction.commandName === 'invite') return interaction.reply(invite(interaction))
  const admin = isAdmin(interaction)
  const staff = isStaff(interaction)
  const serverAdmin = ['github', 'setup', 'track', 'support'].includes(interaction.commandName) && interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
  const everyone = ['license', 'lookup', 'link', 'todo'].includes(interaction.commandName)
  if (!interaction.inCachedGuild() || !(staff || serverAdmin || everyone)) {
    return interaction.reply({ content: "You're not allowed to use this command.", flags: MessageFlags.Ephemeral })
  }
  if (interaction.commandName === 'support') return support(interaction)
  if (interaction.commandName !== 'license' && !admin && !licensed(interaction.guildId)) {
    return interaction.reply({ content: licenseStatus(interaction.guildId), flags: MessageFlags.Ephemeral })
  }

  if (interaction.commandName === 'lookup') {
    await interaction.deferReply()
    try {
      return await interaction.editReply(await lookup(interaction))
    } catch (err) {
      return interaction.editReply(`Couldn't show that: ${/^github 404 /.test(err.message) ? 'GitHub can\'t find it, or it\'s in a repo this server can\'t see.' : err.message}`)
    }
  }

  const slow = { setup, systeminfo: systemInfo, github, link, track, todo }[interaction.commandName]
  if (slow) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    try {
      return await interaction.editReply(await slow(interaction, staff))
    } catch (err) {
      return interaction.editReply(`${interaction.commandName} failed: ${err.message}`)
    }
  }

  const settings = settingsHandlers[interaction.commandName]
  let content
  try {
    content = settings ? await settings(interaction) : interaction.commandName === 'license' ? license(interaction) : feed(interaction)
  } catch (err) {
    content = `${interaction.commandName} failed: ${err.message}`
  }
  saveConfig()
  await interaction.reply({ content, flags: MessageFlags.Ephemeral })
}
