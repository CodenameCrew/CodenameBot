import { SlashCommandBuilder, ChannelType, PermissionFlagsBits, MessageFlags, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, UserSelectMenuBuilder, StringSelectMenuBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, SeparatorBuilder, TextDisplayBuilder } from 'discord.js'
import { ctx } from './ctx.js'
import { load, persist } from './db.js'
import { gh, limitedUntil } from './github.js'
import { licensed } from './licenses.js'
import { openRepo } from './access.js'
import { repoName } from './routes.js'

const minute = 60000
const day = 24 * 60 * minute
const periods = { daily: day, weekly: 7 * day }
const maxTasks = 100
const maxSubs = 20
const failing = new Map()
let ticking = false

export const todos = load('todos')
const blank = () => ({ on: false, channel: '', message: '', repo: '', directors: [], next: 1, tasks: [], reminders: [] })
const listOf = guild => todos[guild] ??= blank()
const saveTodos = () => persist('todos', todos)
const same = (a, b) => a.toLowerCase() === b.toLowerCase()
const hidden = content => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } })
const offText = 'The todo list is off here. Someone with Manage Server can turn it on with `/todo setup` or on the panel.'
const otherText = 'Only people with Manage Server or a director role can pick someone else.'

export function todoSettings(guild) {
  const { on, channel, repo, directors } = { ...blank(), ...todos[guild] }
  return { on, channel, repo, directors }
}

export function forgetTodos(guild) {
  delete todos[guild]
  saveTodos()
}

const peopleOption = (o, text) => o.setName('people').setDescription(text)
const taskOption = (o, text = 'The task') => o.setName('task').setDescription(text).setRequired(true).setAutocomplete(true)
const textChannel = o => o.setName('channel').setDescription('Defaults to this channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
export const todoCommand = new SlashCommandBuilder().setName('todo').setDescription('A todo list for this server, with reminders')
  .addSubcommand(sub => sub.setName('setup').setDescription('Turn the todo list on in this channel').addStringOption(o => o.setName('link').setDescription('The link of a repo whose issues and pull requests can be claimed')).addChannelOption(textChannel))
  .addSubcommand(sub => sub.setName('off').setDescription('Turn the todo list off, the tasks are kept'))
  .addSubcommand(sub => sub.setName('director').setDescription('Let a role give tasks to others, or stop letting it').addRoleOption(o => o.setName('role').setDescription('The role').setRequired(true)))
  .addSubcommand(sub => sub.setName('post').setDescription('Post the todo list again').addChannelOption(textChannel))
  .addSubcommand(sub => sub.setName('mine').setDescription('Show your tasks and mark them as done'))
  .addSubcommand(sub => sub.setName('add').setDescription('Add a task').addStringOption(o => o.setName('title').setDescription('What has to be done').setRequired(true).setMaxLength(150)).addStringOption(o => peopleOption(o, 'Mention who it\'s for, defaults to you')).addStringOption(o => o.setName('subtasks').setDescription('Smaller steps, split by ;')))
  .addSubcommand(sub => sub.setName('claim').setDescription('Take an issue or pull request from GitHub').addStringOption(o => o.setName('issue').setDescription('Pick one, or paste its link').setRequired(true).setAutocomplete(true)).addStringOption(o => peopleOption(o, 'Mention who it\'s for, defaults to you')))
  .addSubcommand(sub => sub.setName('subtask').setDescription('Add a step to a task').addStringOption(o => taskOption(o)).addStringOption(o => o.setName('title').setDescription('What has to be done').setRequired(true).setMaxLength(150)))
  .addSubcommand(sub => sub.setName('assign').setDescription('Add people to a task').addStringOption(o => taskOption(o)).addStringOption(o => peopleOption(o, 'Mention who to add, defaults to you')))
  .addSubcommand(sub => sub.setName('unassign').setDescription('Take people off a task').addStringOption(o => taskOption(o)).addStringOption(o => peopleOption(o, 'Mention who to take off, defaults to you')))
  .addSubcommand(sub => sub.setName('done').setDescription('Mark a task or step as done').addStringOption(o => taskOption(o)))
  .addSubcommand(sub => sub.setName('undo').setDescription('Mark a task or step as not done').addStringOption(o => taskOption(o)))
  .addSubcommand(sub => sub.setName('remove').setDescription('Delete a task').addStringOption(o => taskOption(o)))
  .addSubcommand(sub => sub.setName('remind').setDescription('Get reminded about your tasks, or about one task')
    .addStringOption(o => o.setName('every').setDescription('How often').setRequired(true).addChoices({ name: 'Every day', value: 'daily' }, { name: 'Every week', value: 'weekly' }, { name: 'Off', value: 'off' }))
    .addStringOption(o => taskOption(o, 'Only this task, defaults to all of your tasks').setRequired(false))
    .addUserOption(o => o.setName('person').setDescription('Who to remind, defaults to you')))

const manager = interaction => interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)
const director = (interaction, list) => manager(interaction) || (list.directors.length > 0 && interaction.member.roles.cache.hasAny(...list.directors))
const mentions = ids => ids.map(id => `<@${id}>`).join(', ')
const clean = text => text.replace(/\s+/g, ' ').trim().slice(0, 150)
const steps = (text, split) => (text ?? '').split(split).map(clean).filter(Boolean).slice(0, maxSubs).map(title => ({ title, done: false }))
const box = done => done ? '✅' : '⬜'
const linked = (title, url) => `[${title.replace(/[[\]]/g, '')}](${url})`
const taskName = task => task.issue ? linked(task.title, task.issue.url) : `**${task.title}**`
const stepCount = task => task.subs.length ? ` (${task.subs.filter(sub => sub.done).length}/${task.subs.length})` : ''
const taskLines = task => [`- ${box(task.done)} \`${task.id}\` ${taskName(task)} · ${mentions(task.users)}`, ...task.subs.map((sub, i) => `  - ${box(sub.done)} \`${task.id}.${i + 1}\` ${sub.url ? linked(sub.title, sub.url) : sub.title}`)].join('\n')

function find(list, ref) {
  const [id, step] = String(ref ?? '').split('.').map(Number)
  const task = list.tasks.find(item => item.id === id)
  return { task, step, sub: step ? task?.subs[step - 1] : undefined }
}

function board(guild) {
  const list = todos[guild]
  const open = list.tasks.filter(task => !task.done)
  const done = list.tasks.filter(task => task.done).sort((a, b) => b.doneAt - a.doneAt)
  const lines = []
  let size = 0
  for (const task of [...open, ...done.slice(0, 5)]) {
    const text = taskLines(task)
    if (size + text.length > 3300) break
    lines.push(text)
    size += text.length + 1
  }
  const left = open.length - lines.length
  const container = new ContainerBuilder().setAccentColor(0xb265bd)
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## Todo list\n-# ${open.length} to do, ${done.length} done${list.repo ? ` · issues and pull requests from ${linked(list.repo, `https://github.com/${list.repo}`)}` : ''}`))
  container.addSeparatorComponents(new SeparatorBuilder())
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent([...lines, ...(left > 0 ? [`-# and ${left} more, see yours with /todo mine`] : [])].join('\n') || 'Nothing to do. Add a task to start.'))
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('todo:add').setLabel('Add a task').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('todo:mine').setLabel('My tasks').setStyle(ButtonStyle.Secondary),
    ...(list.repo ? [new ButtonBuilder().setCustomId('todo:claim').setLabel('Claim an issue').setStyle(ButtonStyle.Secondary)] : [])
  ))
  return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }
}

async function refresh(guild) {
  saveTodos()
  const list = todos[guild]
  if (!list.on || !list.message) return
  try {
    const channel = await ctx.client.channels.fetch(list.channel)
    await channel.messages.edit(list.message, board(guild))
  } catch (err) {
    if (err.code === 10008) list.message = ''
    console.log(`todo list update failed in ${guild}: ${err.message}`)
    saveTodos()
  }
}

async function postBoard(guild, channelId) {
  const list = todos[guild]
  const channel = await ctx.client.channels.fetch(channelId)
  if (channel.guildId !== guild) throw new Error('that channel is in another server.')
  const old = { channel: list.channel, message: list.message }
  const message = await channel.send(board(guild))
  Object.assign(list, { channel: channelId, message: message.id })
  saveTodos()
  if (old.message) await ctx.client.channels.fetch(old.channel).then(before => before.messages.delete(old.message)).catch(() => {})
}

export async function setupTodo(guild, { on, channel, repo, directors }) {
  const list = listOf(guild)
  let name = repo ? list.repo : ''
  if (repo && !same(repo, list.repo)) {
    const typed = repoName(repo)
    if (!typed?.includes('/')) throw new Error('Paste the link of a repo for the todo list, like https://github.com/CodenameCrew/CodenameEngine.')
    const opened = await openRepo(guild, typed).catch(() => null)
    if (!opened) throw new Error(`The bot can't see ${typed}. A private repo has to be one of this server's watched repos first.`)
    name = opened.info.full_name
  }
  const before = { ...list }
  Object.assign(list, { on, directors, repo: name })
  if (on && (channel !== list.channel || !list.message)) {
    return postBoard(guild, channel).catch(err => {
      Object.assign(list, before)
      throw err
    })
  }
  if (channel !== list.channel) Object.assign(list, { channel, message: '' })
  return refresh(guild)
}

function addTask(list, task) {
  if (list.tasks.filter(item => !item.done).length >= maxTasks) throw new Error(`there can be ${maxTasks} open tasks at most, finish some first.`)
  const added = { id: list.next++, title: '', users: [], subs: [], issue: null, done: false, doneAt: null, made: Date.now(), ...task }
  list.tasks.push(added)
  return added
}

const finish = (task, done) => Object.assign(task, { done, doneAt: done ? Date.now() : null })

function setDone(list, ref, done, user, boss) {
  const { task, sub, step } = find(list, ref)
  if (!task || (step && !sub)) return 'That task doesn\'t exist.'
  if (task.issue) return `${taskName(task)} is synced with GitHub, so it has to be ${done ? 'closed' : 'reopened'} there.`
  if (!boss && !task.users.includes(user)) return 'That one isn\'t yours.'
  if (sub) sub.done = done
  else for (const item of task.subs) item.done = done
  finish(task, sub ? task.subs.every(item => item.done) : done)
  return `Marked ${sub ? `**${sub.title}**` : taskName(task)} as ${done ? 'done' : 'not done'}.${sub && task.done ? ` That was the last step, so ${taskName(task)} is done too.` : ''}`
}

function pickPeople(text, user, boss) {
  if (!text) return { users: [user] }
  const users = [...new Set([...text.matchAll(/<@!?(\d{17,20})>/g)].map(match => match[1]))].slice(0, 10)
  if (!users.length) return { problem: 'Mention people with @ to pick them.' }
  if (!boss && users.some(id => id !== user)) return { problem: otherText }
  return { users }
}

async function pullIssue(guild, repo, number) {
  const { info, token } = await openRepo(guild, repo)
  const issue = await gh(`/repos/${info.full_name}/issues/${number}`, token)
  const subs = issue.sub_issues_summary?.total ? await gh(`/repos/${info.full_name}/issues/${number}/sub_issues?per_page=${maxSubs}`, token) : []
  return {
    title: clean(issue.title),
    issue: { repo: info.full_name, number: issue.number, url: issue.html_url },
    subs: subs.map(sub => ({ title: clean(sub.title), done: sub.state === 'closed', url: sub.html_url })),
    closed: issue.state === 'closed'
  }
}

async function openIssues(guild) {
  const list = todos[guild]
  if (!list.repo) return []
  const { info, token } = await openRepo(guild, list.repo)
  const issues = await gh(`/repos/${info.full_name}/issues?state=open&sort=updated&per_page=100`, token)
  return issues.filter(issue => !list.tasks.some(task => task.issue?.number === issue.number && same(task.issue.repo, info.full_name)))
}

async function claim(guild, text, users, by) {
  const list = todos[guild]
  const link = text.match(/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)/i)
  const repo = link?.[1] ?? list.repo
  const number = Number(link?.[2] ?? text.match(/^#?(\d+)$/)?.[1])
  if (!number) throw new Error('pick one from the list, or paste the link of an issue or pull request.')
  if (!repo) throw new Error('paste its link, this todo list isn\'t synced with a repo.')
  const taken = list.tasks.find(task => task.issue?.number === number && same(task.issue.repo, repo))
  if (taken) {
    taken.users = [...new Set([...taken.users, ...users])]
    return taken
  }
  const found = await pullIssue(guild, repo, number).catch(() => null)
  if (!found) throw new Error(`the bot can't see #${number} in ${repo}.`)
  const { closed, ...task } = found
  if (closed) throw new Error(`#${number} is already closed.`)
  return addTask(list, { ...task, users, by })
}

function myTasks(guild, user) {
  const mine = todos[guild].tasks.filter(task => !task.done && task.users.includes(user))
  const options = mine.filter(task => !task.issue).flatMap(task => task.subs.length
    ? task.subs.map((sub, i) => ({ done: sub.done, label: `${task.id}.${i + 1} ${sub.title}`, value: `${task.id}.${i + 1}` }))
    : [{ done: false, label: `${task.id} ${task.title}`, value: String(task.id) }]).filter(option => !option.done).slice(0, 25)
  const menu = () => new StringSelectMenuBuilder().setCustomId('todo:done').setPlaceholder('Mark as done').setMaxValues(options.length).addOptions(options.map(({ label, value }) => ({ label: label.slice(0, 100), value })))
  return {
    content: (mine.length ? `**You still have some tasks to do:**\n${mine.map(taskLines).join('\n')}` : 'You have nothing left to do.').slice(0, 2000),
    components: options.length ? [new ActionRowBuilder().addComponents(menu())] : [],
    allowedMentions: { parse: [] }
  }
}

function addForm(user) {
  const text = (id, label, style, max, required) => new LabelBuilder().setLabel(label).setTextInputComponent(new TextInputBuilder().setCustomId(id).setStyle(style).setMaxLength(max).setRequired(required))
  return new ModalBuilder().setCustomId('todo:add').setTitle('Add a task').addLabelComponents(
    text('title', 'What has to be done?', TextInputStyle.Short, 150, true),
    new LabelBuilder().setLabel('Who does it?').setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId('people').setMaxValues(10).setDefaultUsers(user).setRequired(true)),
    text('subtasks', 'Smaller steps, one per line', TextInputStyle.Paragraph, 1500, false)
  )
}

function remind(interaction, list, boss) {
  const every = interaction.options.getString('every')
  const person = interaction.options.getUser('person') ?? interaction.user
  const ref = interaction.options.getString('task')
  const self = person.id === interaction.user.id
  if (!self && !boss) return otherText
  const { task } = find(list, ref)
  if (ref && !task) return 'That task doesn\'t exist.'
  const id = task?.id ?? null
  const what = task ? taskName(task) : self ? 'your tasks' : 'their tasks'
  const before = list.reminders.length
  list.reminders = list.reminders.filter(item => item.user !== person.id || item.task !== id)
  if (every === 'off') {
    const had = list.reminders.length < before
    saveTodos()
    return had ? `No more reminders about ${what}.` : 'There was no reminder for that.'
  }
  if (task?.done) return 'That task is already done.'
  const at = Date.now() + periods[every]
  list.reminders.push({ user: person.id, task: id, every, channel: interaction.channelId, at })
  saveTodos()
  return `${self ? 'You' : mentions([person.id])} will be reminded about ${what} here every ${every === 'daily' ? 'day' : 'week'}, the first time <t:${Math.floor(at / 1000)}:R>.`
}

function editTask(sub, options, list, users, user, boss) {
  const { task } = find(list, options.getString('task'))
  if (!task) return 'That task doesn\'t exist.'
  if (sub === 'assign') {
    task.users = [...new Set([...task.users, ...users])]
    return `${taskName(task)} is for ${mentions(task.users)} now.`
  }
  if (sub === 'unassign') {
    const left = task.users.filter(id => !users.includes(id))
    if (!left.length) return 'Someone has to have the task. Add another person first, or delete it with `/todo remove`.'
    task.users = left
    return `${taskName(task)} is for ${mentions(left)} now.`
  }
  if (sub === 'remove') {
    if (!boss && task.by !== user) return 'Only the person who added it, people with Manage Server or a director role can delete it.'
    list.tasks = list.tasks.filter(item => item !== task)
    list.reminders = list.reminders.filter(item => item.task !== task.id)
    return `Deleted ${taskName(task)}.`
  }
  if (!boss && !task.users.includes(user)) return 'That one isn\'t yours.'
  if (task.issue) return 'That one is synced with GitHub, add a sub-issue there instead.'
  if (task.subs.length >= maxSubs) return `A task can have ${maxSubs} steps at most.`
  const title = clean(options.getString('title'))
  task.subs.push({ title, done: false })
  finish(task, false)
  return `Added **${title}** to ${taskName(task)}.`
}

export async function todo(interaction) {
  const { guildId, options } = interaction
  const user = interaction.user.id
  const sub = options.getSubcommand()
  const list = listOf(guildId)
  const boss = director(interaction, list)
  const channel = options.getChannel('channel') ?? interaction.channel
  if (['setup', 'off', 'director'].includes(sub) && !manager(interaction)) return 'You need the Manage Server permission for that.'

  if (sub === 'setup') {
    await setupTodo(guildId, { on: true, channel: channel.id, repo: options.getString('link')?.trim() || list.repo, directors: list.directors })
    return `The todo list is on in ${channel}.${list.repo ? ` People can claim issues and pull requests from \`${list.repo}\`.` : ''} Everyone can add tasks for themselves. People with Manage Server or a role from \`/todo director\` can give them to others.`
  }
  if (!list.on) return offText
  if (sub === 'off') {
    list.on = false
    saveTodos()
    return 'The todo list is off and reminders are paused. The tasks are still there if you turn it back on.'
  }
  if (sub === 'director') {
    const role = options.getRole('role')
    const index = list.directors.indexOf(role.id)
    if (index === -1) list.directors.push(role.id)
    else list.directors.splice(index, 1)
    saveTodos()
    return index === -1 ? `${role} can give tasks to others now.` : `${role} can't give tasks to others anymore.`
  }
  if (sub === 'post') {
    await postBoard(guildId, channel.id)
    return `Posted the todo list in ${channel}.`
  }
  if (sub === 'mine') return myTasks(guildId, user)
  if (sub === 'remind') return remind(interaction, list, boss)

  const { users, problem } = pickPeople(options.getString('people'), user, boss)
  if (problem) return problem
  let text
  if (sub === 'done' || sub === 'undo') text = setDone(list, options.getString('task'), sub === 'done', user, boss)
  else if (sub === 'add' || sub === 'claim') {
    const task = sub === 'claim' ? await claim(guildId, options.getString('issue').trim(), users, user) : addTask(list, { title: clean(options.getString('title')), subs: steps(options.getString('subtasks'), ';'), users, by: user })
    text = `${taskName(task)} is on the list for ${mentions(task.users)}.`
  } else text = editTask(sub, options, list, users, user, boss)
  await refresh(guildId)
  return text
}

export async function suggestTodo(interaction) {
  const { name, value } = interaction.options.getFocused(true)
  const list = todos[interaction.guildId]
  let options = []
  if (list?.on && licensed(interaction.guildId)) {
    const sub = interaction.options.getSubcommand()
    if (name === 'issue') options = (await openIssues(interaction.guildId).catch(() => [])).map(issue => ({ name: `#${issue.number} ${issue.title}`, value: String(issue.number) }))
    else if (['done', 'undo'].includes(sub)) {
      options = list.tasks.filter(task => !task.issue).flatMap(task => [
        { name: `${task.id} ${task.title}${stepCount(task)}`, value: String(task.id), done: task.done },
        ...task.subs.map((step, i) => ({ name: `${task.id}.${i + 1} ${step.title}`, value: `${task.id}.${i + 1}`, done: step.done }))
      ]).filter(option => option.done === (sub === 'undo'))
    } else options = list.tasks.filter(task => sub !== 'remind' || !task.done).map(task => ({ name: `${task.id} ${task.title}${stepCount(task)}`, value: String(task.id) }))
  }
  return interaction.respond(options.filter(option => option.name.toLowerCase().includes(value.toLowerCase())).slice(0, 25).map(option => ({ name: option.name.slice(0, 100), value: option.value }))).catch(() => {})
}

export async function todoAction(interaction) {
  const { guildId } = interaction
  const user = interaction.user.id
  const list = todos[guildId]
  if (!list?.on) return interaction.reply(hidden(offText))
  const boss = director(interaction, list)
  const action = interaction.customId.split(':')[1]

  if (action === 'mine') return interaction.reply({ ...myTasks(guildId, user), flags: MessageFlags.Ephemeral })
  if (action === 'done') {
    for (const value of interaction.values) setDone(list, value, true, user, boss)
    await interaction.update(myTasks(guildId, user))
    return refresh(guildId)
  }
  if (action === 'claim') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    const issues = (await openIssues(guildId)).slice(0, 25)
    if (!issues.length) return interaction.editReply('There\'s nothing open on GitHub that nobody claimed.')
    const menu = new StringSelectMenuBuilder().setCustomId('todo:take').setPlaceholder('Pick what you want to do').setMaxValues(issues.length).addOptions(issues.map(issue => ({ label: `#${issue.number} ${issue.title}`.slice(0, 100), description: issue.pull_request ? 'Pull request' : 'Issue', value: String(issue.number) })))
    return interaction.editReply({ content: `Open issues and pull requests nobody claimed in \`${list.repo}\`, newest activity first. For older ones use \`/todo claim\`.`, components: [new ActionRowBuilder().addComponents(menu)] })
  }
  if (action === 'take') {
    await interaction.deferUpdate()
    const lines = []
    for (const value of interaction.values) lines.push(await claim(guildId, value, [user], user).then(task => `You claimed ${taskName(task)}.`, err => `That didn't work: ${err.message}`))
    await interaction.editReply({ content: `${lines.join('\n')}\nClaimed ones are done once they're closed on GitHub.`.slice(0, 2000), components: [], allowedMentions: { parse: [] } })
    return refresh(guildId)
  }
  if (!interaction.isModalSubmit()) return interaction.showModal(addForm(user))
  const users = [...interaction.fields.getSelectedUsers('people').keys()]
  if (!boss && users.some(id => id !== user)) return interaction.reply(hidden(otherText))
  const task = addTask(list, { title: clean(interaction.fields.getTextInputValue('title')), subs: steps(interaction.fields.getTextInputValue('subtasks'), '\n'), users, by: user })
  await interaction.reply(hidden(`${taskName(task)} is on the list for ${mentions(users)}.`))
  return refresh(guildId)
}

async function syncTasks(guild, list) {
  for (const task of list.tasks.filter(item => item.issue)) {
    if (Date.now() < limitedUntil()) return
    const key = `${guild} ${task.issue.repo}#${task.issue.number}`
    try {
      const { closed, ...changes } = await pullIssue(guild, task.issue.repo, task.issue.number)
      Object.assign(task, changes)
      if (task.done !== closed) finish(task, closed)
      failing.delete(key)
    } catch (err) {
      if (failing.get(key) !== err.message) console.log(`todo sync failed for ${key}: ${err.message}`)
      failing.set(key, err.message)
    }
  }
}

async function sendReminders(guild, list) {
  for (const reminder of list.reminders.filter(item => item.at <= Date.now())) {
    const left = list.tasks.filter(task => !task.done && (reminder.task ? task.id === reminder.task : task.users.includes(reminder.user)))
    while (reminder.at <= Date.now()) reminder.at += periods[reminder.every]
    try {
      let gone = !left.length && !!reminder.task
      if (left.length) {
        const channel = await ctx.client.channels.fetch(reminder.channel).catch(() => ctx.client.channels.fetch(list.channel))
        gone = channel.guildId !== guild || !await channel.guild.members.fetch(reminder.user).then(() => true, err => err.code !== 10007)
        const text = reminder.task ? `${taskName(left[0])} isn't done yet${stepCount(left[0])}.` : `you still have some tasks to do:\n${left.map(task => `- ${taskName(task)}${stepCount(task)}`).join('\n')}`
        if (!gone) await channel.send({ content: `<@${reminder.user}> ${text}`.slice(0, 2000), flags: MessageFlags.SuppressEmbeds, allowedMentions: { users: [reminder.user] } })
      }
      if (gone) list.reminders = list.reminders.filter(item => item !== reminder)
    } catch (err) {
      console.log(`reminder failed in ${guild}: ${err.message}`)
    }
    saveTodos()
  }
}

export async function tickTodos() {
  if (ticking) return
  ticking = true
  try {
    for (const [guild, list] of Object.entries(todos)) {
      if (!list.on || !licensed(guild) || !ctx.client.guilds.cache.has(guild)) continue
      const before = JSON.stringify(list.tasks)
      await syncTasks(guild, list)
      list.tasks = list.tasks.filter(task => !task.done || Date.now() - task.doneAt < 30 * day)
      if (JSON.stringify(list.tasks) !== before) await refresh(guild)
      await sendReminders(guild, list)
    }
  } catch (err) {
    console.log(`todo check failed: ${err.message}`)
  }
  ticking = false
}

export const startTodos = () => setInterval(tickTodos, minute)
