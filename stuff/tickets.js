import { SlashCommandBuilder, MessageFlags, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, SeparatorBuilder, TextDisplayBuilder } from 'discord.js'
import { config, store, save } from './config.js'
import { ctx } from './ctx.js'
import { load, persist } from './db.js'
import { until, licenseStatus, licensesOf, licenseFacts } from './licenses.js'

const limit = 3
export const tickets = load('tickets')
const saveTickets = () => persist('tickets', tickets)
export const ticketsOf = guild => Object.values(tickets).filter(ticket => ticket.guild === guild)
export const supportCommand = new SlashCommandBuilder().setName('support').setDescription('Ask the bot owners for help with this server\'s bot')

const hidden = content => ({ content, flags: MessageFlags.Ephemeral })
const quote = text => text.split('\n').map(line => `> ${line}`).join('\n')
const input = (id, label, style, max) => new LabelBuilder().setLabel(label).setTextInputComponent(new TextInputBuilder().setCustomId(id).setStyle(style).setMaxLength(max).setRequired(true))
const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style)
const staffButtons = id => [button(`ticket:answer:${id}`, 'Answer', ButtonStyle.Primary), button(`ticket:close:${id}`, 'Close')]

function form(id, title, withSubject) {
  const modal = new ModalBuilder().setCustomId(id).setTitle(title)
  if (withSubject) modal.addLabelComponents(input('subject', 'What is it about?', TextInputStyle.Short, 80))
  return modal.addLabelComponents(input('message', 'Message', TextInputStyle.Paragraph, 1500))
}

function card(title, text, buttons = []) {
  const container = new ContainerBuilder().setAccentColor(0xb265bd).addTextDisplayComponents(new TextDisplayBuilder().setContent(title)).addSeparatorComponents(new SeparatorBuilder()).addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
  if (buttons.length) container.addActionRowComponents(new ActionRowBuilder().addComponents(buttons))
  return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }
}

export async function support(interaction) {
  if (!until(interaction.guildId)) return interaction.reply(hidden(licenseStatus(interaction.guildId)))
  if (!config.support.channel) return interaction.reply(hidden('Support tickets aren\'t set up yet, ask the bot owners directly.'))
  if (ticketsOf(interaction.guildId).length >= limit) return interaction.reply(hidden(`This server already has ${limit} open tickets. Wait for an answer on those first.`))
  return interaction.showModal(form('ticket:new', 'Contact support', true))
}

async function open(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const { guild, user } = interaction
  if (ticketsOf(guild.id).length >= limit) return interaction.editReply(`This server already has ${limit} open tickets. Wait for an answer on those first.`)
  const subject = interaction.fields.getTextInputValue('subject').trim()
  const message = interaction.fields.getTextInputValue('message').trim()
  const id = String(store.nextTicket ?? 1)
  store.nextTicket = Number(id) + 1
  save()
  const licenses = licensesOf(guild.id).map(license => {
    const ends = license.expires ? `${license.expires > Date.now() ? 'runs out' : 'ran out'} <t:${Math.floor(license.expires / 1000)}:R>` : 'never runs out'
    return `- \`${license.key}\` ${[ends, licenseFacts(license)].filter(Boolean).join(', ')}`
  })
  const forum = await ctx.client.channels.fetch(config.support.channel)
  const thread = await forum.threads.create({
    name: `#${id} ${subject}`.slice(0, 100),
    message: card(`## Ticket #${id}\n**${subject}**\n-# From <@${user.id}> (${user.username}) in ${guild.name} (\`${guild.id}\`)`, `${quote(message)}\n\n**License**\n${licenses.join('\n')}`.slice(0, 3500), staffButtons(id))
  })
  tickets[id] = { id, guild: guild.id, user: user.id, channel: interaction.channelId, subject, thread: thread.id, url: thread.url, made: Date.now(), answer: '' }
  saveTickets()
  return interaction.editReply(`Sent ticket #${id} to the bot owners. The answer comes in your DMs, or as a ping here if those are closed.`)
}

const answerCard = ticket => [`## Ticket #${ticket.id} got an answer\n**${ticket.subject}**`, quote(ticket.answer), [button(`ticket:reply:${ticket.id}`, 'Reply', ButtonStyle.Primary)]]

async function answer(interaction, ticket) {
  await interaction.deferReply()
  ticket.answer = interaction.fields.getTextInputValue('message').trim()
  saveTickets()
  let result = 'They got it in their DMs.'
  try {
    const user = await ctx.client.users.fetch(ticket.user)
    await user.send(card(...answerCard(ticket)))
  } catch {
    const channel = await ctx.client.channels.fetch(ticket.channel)
    await channel.send({ content: `<@${ticket.user}> your support ticket #${ticket.id} got an answer.`, components: [new ActionRowBuilder().addComponents(button(`ticket:read:${ticket.id}`, 'Read it'))], allowedMentions: { users: [ticket.user] } })
    result = 'Their DMs are closed, so they got pinged in their server.'
  }
  return interaction.editReply(card(`**<@${interaction.user.id}> answered**\n-# ${result}`, quote(ticket.answer)))
}

async function reply(interaction, ticket) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const thread = await ctx.client.channels.fetch(ticket.thread)
  if (thread.archived) await thread.edit({ archived: false })
  await thread.send(card(`**<@${interaction.user.id}> replied**`, quote(interaction.fields.getTextInputValue('message').trim()), staffButtons(ticket.id)))
  return interaction.editReply('Sent.')
}

async function close(interaction, ticket) {
  delete tickets[ticket.id]
  saveTickets()
  await interaction.reply({ content: `<@${interaction.user.id}> closed ticket #${ticket.id}.`, allowedMentions: { parse: [] } })
  const user = await ctx.client.users.fetch(ticket.user).catch(() => null)
  await user?.send(card(`## Ticket #${ticket.id} is closed\n**${ticket.subject}**`, 'If you still need help, open a new one with `/support` in your server.')).catch(() => {})
  await interaction.channel.edit({ archived: true, locked: true }).catch(err => console.log(`closing ticket ${ticket.id} failed: ${err.message}`))
}

export async function ticketAction(interaction, staff) {
  const [, action, id] = interaction.customId.split(':')
  if (action === 'new') return open(interaction)
  const ticket = tickets[id]
  if (!ticket) return interaction.reply(hidden('That ticket is closed. Open a new one with `/support`.'))
  const allowed = ['answer', 'close'].includes(action) ? staff && interaction.channelId === ticket.thread : interaction.user.id === ticket.user
  if (!allowed) return interaction.reply(hidden('You can\'t do that on this ticket.'))
  if (action === 'close') return close(interaction, ticket)
  if (action === 'read') return interaction.reply({ ...card(...answerCard(ticket)), flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral })
  if (!interaction.isModalSubmit()) return interaction.showModal(form(interaction.customId, `Ticket #${id}`))
  return action === 'answer' ? answer(interaction, ticket) : reply(interaction, ticket)
}
