import { SlashCommandBuilder, ChannelType } from 'discord.js'
import { config, allChannels } from './config.js'
import { gh } from './github.js'
import { codeModes } from './feeds.js'
import { repoName } from './routes.js'

const fullName = /^[\w.-]+\/[\w.-]+$/
const readRepo = i => repoName(i.options.getString('name')) ?? i.options.getString('name').trim()
const forumDefaults = { 'Engine PR': ['Accepted/Merged', 'Rejected'], 'Library-Fork PR': ['Accepted/Merged', 'Rejected'], Issues: ['Closed'] }

const lists = {
  repo: {
    key: 'repos',
    title: 'Watched repos',
    desc: 'Choose which GitHub owners or repos get watched',
    option: ['name', 'A GitHub link, owner or owner/repo'],
    read: readRepo,
    async check(name) {
      if (!/^[\w.-]+(\/[\w.-]+)?$/.test(name)) return 'Use `owner` or `owner/repo`.'
      try {
        await gh(name.includes('/') ? `/repos/${name}` : `/users/${name}`)
      } catch {
        return `Couldn't find ${name} on GitHub.`
      }
    }
  },
  exclude: {
    key: 'excludedRepos',
    title: 'Excluded repos',
    desc: 'Choose repos that are skipped even when their owner is watched',
    option: ['name', 'A GitHub link or owner/repo'],
    read: readRepo,
    check: name => fullName.test(name) ? undefined : 'Use `owner/repo`.'
  },
  official: {
    key: 'officialRepos',
    title: 'Official repos',
    desc: 'Choose repos whose pull requests count as official',
    option: ['name', 'A GitHub link or owner/repo'],
    read: readRepo,
    check: name => fullName.test(name) ? undefined : 'Use `owner/repo`.'
  },
  admins: {
    key: 'admins',
    title: 'Bot admins',
    desc: 'Choose who can change every bot setting, with commands and on the panel',
    option: ['user', 'The user', 'user'],
    read: i => i.options.getUser('user').id,
    show: id => `<@${id}>`
  },
  roles: {
    key: 'allowedRoles',
    title: 'Allowed roles',
    desc: 'Choose which roles can use the bot commands',
    option: ['role', 'The role', 'role'],
    read: i => i.options.getRole('role').id,
    show: id => `<@&${id}>`,
    keepOne: true
  }
}

const listCommands = Object.entries(lists).map(([name, { desc, option: [optionName, optionDesc, type] }]) => {
  const adder = { role: 'addRoleOption', user: 'addUserOption' }[type] ?? 'addStringOption'
  const addOption = sub => sub[adder](o => o.setName(optionName).setDescription(optionDesc).setRequired(true))
  return new SlashCommandBuilder().setName(name).setDescription(desc)
    .addSubcommand(sub => addOption(sub.setName('add').setDescription('Add to the list')))
    .addSubcommand(sub => addOption(sub.setName('remove').setDescription('Remove from the list')))
    .addSubcommand(sub => sub.setName('list').setDescription('Show the list'))
})

const buildsCommand = new SlashCommandBuilder().setName('builds').setDescription('Choose which workflows show up under commits')
  .addSubcommand(sub => sub.setName('add').setDescription('Track a workflow, or change its emoji').addStringOption(o => o.setName('name').setDescription('Exact workflow name').setRequired(true)).addStringOption(o => o.setName('emoji').setDescription('Emoji shown next to it')))
  .addSubcommand(sub => sub.setName('remove').setDescription('Stop tracking a workflow').addStringOption(o => o.setName('name').setDescription('Exact workflow name').setRequired(true)))
  .addSubcommand(sub => sub.setName('list').setDescription('Show tracked workflows'))

const settingsCommand = new SlashCommandBuilder().setName('settings').setDescription('Change general bot settings')
  .addSubcommand(sub => sub.setName('poll').setDescription('How often GitHub is checked').addIntegerOption(o => o.setName('seconds').setDescription('Seconds between checks').setMinValue(2).setMaxValue(3600).setRequired(true)))
  .addSubcommand(sub => sub.setName('branch').setDescription('Only watch some branches, leave empty to watch all').addStringOption(o => o.setName('name').setDescription('Branch names split by commas')).addStringOption(o => o.setName('repo').setDescription('Only for this repo, defaults to every repo')))
  .addSubcommand(sub => sub.setName('diffs').setDescription('Show code changes in commits and pull requests').addStringOption(o => o.setName('show').setDescription('Which repos').setRequired(true).addChoices(...Object.entries(codeModes).map(([value, name]) => ({ name, value: value || 'off' })))))
  .addSubcommand(sub => sub.setName('support').setDescription('Choose the forum support tickets go to, leave empty to turn them off').addChannelOption(o => o.setName('channel').setDescription('The forum channel').addChannelTypes(ChannelType.GuildForum)))
  .addSubcommand(sub => sub.setName('show').setDescription('Show the current settings'))

const forumChannel = o => o.setName('channel').setDescription('The forum channel').addChannelTypes(ChannelType.GuildForum).setRequired(true)
const bugSyncCommand = new SlashCommandBuilder().setName('bugsync').setDescription('Sync the public and dev bug report forums')
  .addSubcommand(sub => sub.setName('public').setDescription('Set the public server forum').addChannelOption(forumChannel))
  .addSubcommand(sub => sub.setName('dev').setDescription('Set the dev server forum').addChannelOption(forumChannel))
  .addSubcommand(sub => sub.setName('off').setDescription('Turn the sync off'))
  .addSubcommand(sub => sub.setName('status').setDescription('Show the synced forums'))

const forumNames = Object.keys(forumDefaults).map(name => ({ name, value: name }))
const forumCommand = new SlashCommandBuilder().setName('forum').setDescription('Choose where pull request and issue threads are made')
  .addSubcommand(sub => sub.setName('set').setDescription('Set the forum for a thread type').addStringOption(o => o.setName('type').setDescription('Thread type').addChoices(...forumNames).setRequired(true)).addChannelOption(forumChannel))
  .addSubcommand(sub => sub.setName('remove').setDescription('Stop making threads of a type').addStringOption(o => o.setName('type').setDescription('Thread type').addChoices(...forumNames).setRequired(true)))
  .addSubcommand(sub => sub.setName('list').setDescription('Show the thread forums'))

export const settingsCommands = [...listCommands, buildsCommand, settingsCommand, bugSyncCommand, forumCommand]

async function editList(interaction) {
  const entry = lists[interaction.commandName]
  const list = config[entry.key]
  const show = value => entry.show?.(value) ?? `\`${value}\``
  const sub = interaction.options.getSubcommand()
  if (sub === 'list') return list.length ? `${entry.title}:\n${list.map(value => `- ${show(value)}`).join('\n')}` : `${entry.title}: nothing set.`

  const value = entry.read(interaction)
  const index = list.findIndex(item => item.toLowerCase() === value.toLowerCase())
  if (sub === 'add') {
    if (index !== -1) return `${show(value)} is already in the list.`
    const problem = await entry.check?.(value)
    if (problem) return problem
    list.push(value)
    return `Added ${show(value)}.`
  }
  if (index === -1) return `${show(value)} isn't in the list.`
  if (entry.keepOne && list.length === 1) return 'That\'s the last one, removing it would lock everyone out of the commands.'
  list.splice(index, 1)
  return `Removed ${show(value)}.`
}

function builds(interaction) {
  const sub = interaction.options.getSubcommand()
  if (sub === 'list') return config.tracked.length ? `Tracked workflows:\n${config.tracked.map(({ name, emoji }) => `- ${[emoji, name].filter(Boolean).join(' ')}`).join('\n')}` : 'No workflows tracked.'

  const name = interaction.options.getString('name').trim()
  const emoji = interaction.options.getString('emoji')?.trim()
  const found = config.tracked.find(item => item.name.toLowerCase() === name.toLowerCase())
  if (sub === 'add') {
    if (found) {
      if (emoji) found.emoji = emoji
      return `${found.name} is already tracked${emoji ? ', emoji updated' : ''}.`
    }
    config.tracked.push(emoji ? { name, emoji } : { name })
    return `Tracking ${name}.`
  }
  if (!found) return `${name} isn't tracked.`
  config.tracked.splice(config.tracked.indexOf(found), 1)
  return `Stopped tracking ${name}.`
}

function settings(interaction) {
  const sub = interaction.options.getSubcommand()
  if (sub === 'poll') {
    config.pollSeconds = interaction.options.getInteger('seconds')
    return `GitHub will be checked every ${config.pollSeconds} seconds, starting after the current check.`
  }
  if (sub === 'branch') {
    const names = [...new Set((interaction.options.getString('name') ?? '').split(',').map(name => name.trim()).filter(Boolean))]
    const typed = interaction.options.getString('repo')
    const repo = typed ? repoName(typed) : '*'
    if (!repo || (typed && !repo.includes('/'))) return 'Use a GitHub link or `owner/repo`.'
    const key = Object.keys(config.branches).find(name => name.toLowerCase() === repo.toLowerCase()) ?? repo
    delete config.branches[key]
    if (names.length || (typed && config.branches['*'])) config.branches[key] = names
    const where = typed ? `\`${repo}\`` : 'every repo without its own branches'
    return names.length ? `Only watching ${names.map(name => `\`${name}\``).join(', ')} of ${where}.` : `Watching all branches of ${where}.`
  }
  if (sub === 'diffs') {
    const mode = interaction.options.getString('show')
    config.diffs = mode === 'off' ? '' : mode
    return `Code changes: ${codeModes[config.diffs].toLowerCase()}.`
  }
  if (sub === 'support') {
    const channel = interaction.options.getChannel('channel')
    config.support.channel = channel?.id ?? ''
    return channel ? `Support tickets go to ${channel} now. People open them with \`/support\`.` : 'Support tickets are off.'
  }
  const bug = config.bugSync ?? {}
  return [
    `- Poll: every ${config.pollSeconds || 30}s`,
    `- Branches: ${Object.entries(config.branches).map(([repo, names]) => `${repo === '*' ? 'every repo' : repo}: ${names.join(', ') || 'all'}`).join(' · ') || 'all'}`,
    `- Watched repos: ${config.repos.length}, excluded: ${config.excludedRepos.length}, official: ${config.officialRepos.length}`,
    `- Tracked workflows: ${config.tracked.length}`,
    `- Allowed roles: ${config.allowedRoles.length}`,
    `- Bot admins: ${config.admins.length}`,
    `- Feed channels: ${allChannels().length}`,
    `- Code changes: ${codeModes[config.diffs].toLowerCase()}`,
    `- Support tickets: ${config.support.channel ? `<#${config.support.channel}>` : 'off'}`,
    `- Bug sync: ${bug.publicForum && bug.devForum ? 'on' : 'off'}`
  ].join('\n')
}

function bugSync(interaction) {
  const sub = interaction.options.getSubcommand()
  const bug = config.bugSync ??= {}
  const status = () => `Public: ${bug.publicForum ? `<#${bug.publicForum}>` : 'not set'}\nDev: ${bug.devForum ? `<#${bug.devForum}>` : 'not set'}\n${bug.publicForum && bug.devForum ? 'The sync is on.' : 'The sync is off until both are set.'}`
  if (sub === 'status') return status()
  if (sub === 'off') {
    config.bugSync = {}
    return 'Bug sync is off. Linked threads are kept in case you turn it back on.'
  }
  const channel = interaction.options.getChannel('channel')
  const otherKey = sub === 'public' ? 'devForum' : 'publicForum'
  if (bug[otherKey] === channel.id) return 'The public and dev forums can\'t be the same channel.'
  bug[sub === 'public' ? 'publicForum' : 'devForum'] = channel.id
  return status()
}

function forum(interaction) {
  const sub = interaction.options.getSubcommand()
  if (sub === 'list') {
    const lines = Object.entries(config.forums).map(([name, { channel }]) => `- **${name}**: <#${channel}>`)
    return lines.length ? `Thread forums:\n${lines.join('\n')}` : 'No thread forums set.'
  }
  const type = interaction.options.getString('type')
  if (sub === 'remove') {
    if (!config.forums[type]) return `${type} has no forum set.`
    delete config.forums[type]
    return `${type} threads will no longer be made.`
  }
  const channel = interaction.options.getChannel('channel')
  config.forums[type] = { channel: channel.id, tags: Object.fromEntries(forumDefaults[type].map(name => [name, ''])), labels: {} }
  return `${type} threads will be made in ${channel}. Run \`/setup forums\` so the tags get created.`
}

export const settingsHandlers = Object.fromEntries([
  ...Object.keys(lists).map(name => [name, editList]),
  ['builds', builds],
  ['settings', settings],
  ['bugsync', bugSync],
  ['forum', forum]
])
