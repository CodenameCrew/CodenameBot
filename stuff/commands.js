import { SlashCommandBuilder, ChannelType, PermissionFlagsBits, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js'
import { config, allowedRoles, allChannels, commitChannel, saveConfig, panelUrl, inviteUrl } from './config.js'
import { ctx } from './ctx.js'
import { gh } from './github.js'
import { commitLine } from './format.js'
import { baseCard } from './messages.js'
import { watched } from './poll.js'
import { systemInfo } from './system.js'
import { settingsHandlers } from './settings.js'
import { owners, licensed, licenseStatus, license } from './licenses.js'

const kinds = {
  commits: 'Commits',
  officialPulls: 'Official pull requests',
  unofficialPulls: 'Unofficial pull requests',
  comments: 'Comments'
}

const channelOption = option => option.setName('channel').setDescription('Defaults to this channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
const typeOption = option => option.setName('type').setDescription('Only this kind of update, defaults to everything not sent elsewhere').addChoices(...Object.entries(kinds).map(([value, name]) => ({ name, value })))
export const feedCommand = new SlashCommandBuilder().setName('feed').setDescription('Choose where GitHub updates are posted').addSubcommand(sub => sub.setName('add').setDescription('Post GitHub updates in a channel').addChannelOption(channelOption).addStringOption(typeOption)).addSubcommand(sub => sub.setName('remove').setDescription('Stop posting GitHub updates in a channel').addChannelOption(channelOption).addStringOption(typeOption)).addSubcommand(sub => sub.setName('list').setDescription('Show the channels that get GitHub updates'))
export const systemInfoCommand = new SlashCommandBuilder().setName('systeminfo').setDescription('Show the host, its location and current usage')
export const inviteCommand = new SlashCommandBuilder().setName('invite').setDescription('Get a link to add the bot to your server')
export const setupCommand = new SlashCommandBuilder().setName('setup').setDescription('Set up the thread forums and repo commit channels').addSubcommand(sub => sub.setName('forums').setDescription('Create forum tags for GitHub labels and threads for open pull requests')).addSubcommand(sub => sub.setName('commits').setDescription('Post older commits in each repo\'s commit channel').addIntegerOption(o => o.setName('months').setDescription('How far back to go, defaults to 6').setMinValue(1).setMaxValue(120)))

const postingHistory = new Set()

function setup(interaction) {
  return interaction.options.getSubcommand() === 'commits' ? setupCommits(interaction) : setupForums()
}

async function setupCommits(interaction) {
  const months = interaction.options.getInteger('months') ?? 6
  const since = new Date()
  since.setMonth(since.getMonth() - months)

  const targets = {}
  for (const repo of await watched()) {
    const channelId = commitChannel(repo)
    if (channelId) (targets[channelId] ??= []).push(repo)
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
        const info = await gh(`/repos/${repo}`)
        if (new Date(info.pushed_at) < since) continue
        const commits = []
        for (let page = 1; ; page++) {
          const batch = await gh(`/repos/${repo}/commits?sha=${encodeURIComponent(info.default_branch)}&since=${since.toISOString()}&per_page=100&page=${page}`)
          commits.push(...batch)
          if (batch.length < 100) break
        }
        if (commits.length) history.push({ info, commits: commits.reverse() })
      }
      const count = history.reduce((sum, { commits }) => sum + commits.length, 0)
      postingHistory.add(channelId)
      postHistory(channel, history).finally(() => postingHistory.delete(channelId))
      lines.push(`- ${channel}: ${count} commit(s) from ${history.map(({ info }) => info.name).join(', ') || 'nothing'}`)
    } catch (err) {
      lines.push(`- <#${channelId}>: failed, ${err.message}`)
    }
  }
  if (!lines.length) return 'None of the watched repos have a commit channel in config.json.'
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
          blocks: chunk.map(commitLine)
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
  const labels = new Map()
  for (const name of await watched()) {
    try {
      for (const label of await gh(`/repos/${name}/labels?per_page=100`)) labels.set(label.name.toLowerCase(), label.name)
    } catch (err) {
      console.log(`labels failed for ${name}: ${err.message}`)
    }
  }

  const lines = []
  for (const [forumName, forumConfig] of Object.entries(config.forums)) {
    try {
      const forum = await ctx.client.channels.fetch(forumConfig.channel)
      forumConfig.tags ??= {}
      const tagName = name => name.slice(0, 20).toLowerCase()
      const wanted = [...Object.keys(forumConfig.tags), ...labels.values()]
      const missing = wanted.filter(name => !forum.availableTags.some(tag => tag.name.toLowerCase() === tagName(name)))
      const room = Math.max(0, 20 - forum.availableTags.length)
      const adding = missing.slice(0, room)

      const updated = adding.length ? await forum.setAvailableTags([...forum.availableTags, ...adding.map(name => ({ name: name.slice(0, 20) }))]) : forum
      const find = name => updated.availableTags.find(tag => tag.name.toLowerCase() === tagName(name))?.id

      for (const name of Object.keys(forumConfig.tags)) forumConfig.tags[name] = find(name) ?? forumConfig.tags[name]
      forumConfig.labels = Object.fromEntries([...labels.values()].map(name => [name, find(name)]).filter(([, id]) => id))
      lines.push(`- **${forumName}**: ${adding.length} created` + (missing.length > room ? `, ${missing.length - room} skipped (forums max out at 20 tags)` : ''))
    } catch (err) {
      lines.push(`- **${forumName}**: failed, ${err.message}`)
    }
  }
  saveConfig()
  ctx.backfill = true
  return `Found ${labels.size} label(s).\n${lines.join('\n') || 'No forums in config.json.'}\nThreads for open pull requests are created on the next poll.`
}

function feed(interaction, staff) {
  const sub = interaction.options.getSubcommand()
  const channel = interaction.options.getChannel('channel') ?? interaction.channel
  const kind = interaction.options.getString('type')
  const what = kind ? kinds[kind] : 'GitHub updates'
  if (sub === 'add') {
    const list = kind ? (config.routes[kind] ??= []) : config.channels
    if (!list.includes(channel.id)) list.push(channel.id)
    const canSend = channel.permissionsFor(interaction.client.user)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])
    return `${what} will be posted in ${channel}.` + (canSend ? '' : ' I can\'t see or send messages there yet, check my permissions.')
  }
  if (sub === 'remove') {
    if (!kind) config.channels = config.channels.filter(id => id !== channel.id)
    for (const key of kind ? [kind] : Object.keys(config.routes)) {
      config.routes[key] = (config.routes[key] ?? []).filter(id => id !== channel.id)
    }
    if (!kind || kind === 'commits') {
      for (const [repo, id] of Object.entries(config.commitChannels)) if (id === channel.id) delete config.commitChannels[repo]
    }
    return `Stopped posting ${what} in ${channel}.`
  }
  const lines = allChannels().filter(id => staff || interaction.guild.channels.cache.has(id)).map(id => {
    const types = Object.keys(kinds).filter(key => config.routes[key]?.includes(id)).map(key => kinds[key])
    for (const [repo, channel] of Object.entries(config.commitChannels)) if (channel === id) types.push(`Commits from ${repo}`)
    if (config.channels.includes(id)) types.push('Everything else')
    return `- <#${id}>: ${types.join(', ')}`
  })
  return lines.length ? `GitHub updates are posted in:\n${lines.join('\n')}` : 'No channels set, use `/feed add`.'
}

function invite(interaction) {
  const url = inviteUrl(interaction.client.application.id)
  return {
    content: 'Add the bot to your server, then get a license key from the bot owners and run `/license redeem` there. After that, pick your channels with `/feed` or on the panel.',
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Add to server').setURL(url),
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open the panel').setURL(panelUrl)
    )]
  }
}

export async function handleCommand(interaction) {
  if (!interaction.isChatInputCommand() || !(['feed', 'setup', 'systeminfo', 'license', 'invite'].includes(interaction.commandName) || settingsHandlers[interaction.commandName])) return
  if (interaction.commandName === 'invite') return interaction.reply(invite(interaction))
  const owner = owners.includes(interaction.user.id)
  const staff = owner || (interaction.inCachedGuild() && interaction.member.roles.cache.hasAny(...allowedRoles))
  const serverAdmin = interaction.commandName === 'feed' && interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
  if (!interaction.inCachedGuild() || !(staff || serverAdmin || interaction.commandName === 'license')) {
    return interaction.reply({ content: "You're not allowed to use this command.", flags: MessageFlags.Ephemeral })
  }
  if (interaction.commandName !== 'license' && !owner && !licensed(interaction.guildId)) {
    return interaction.reply({ content: licenseStatus(interaction.guildId), flags: MessageFlags.Ephemeral })
  }

  const slow = { setup, systeminfo: systemInfo }[interaction.commandName]
  if (slow) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    try {
      return await interaction.editReply(await slow(interaction))
    } catch (err) {
      return interaction.editReply(`${interaction.commandName} failed: ${err.message}`)
    }
  }

  const settings = settingsHandlers[interaction.commandName]
  let content
  try {
    content = settings ? await settings(interaction) : interaction.commandName === 'license' ? license(interaction) : feed(interaction, staff)
  } catch (err) {
    content = `${interaction.commandName} failed: ${err.message}`
  }
  saveConfig()
  await interaction.reply({ content, flags: MessageFlags.Ephemeral })
}
