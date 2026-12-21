import crypto from 'crypto'
import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js'
import { load, persist, migrate, flag, flagged } from './db.js'
import { panelUrl } from './config.js'
                       // frakits            // heroeyad.
export const owners = ['464025143790927872', '349318484817084416']
export const claimLimit = 1

const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const day = 86400000
migrate(new URL('../licenses.json', import.meta.url), old => {
  persist('licenses', old)
  flag('licenses')
})
let keys = flagged('licenses') ? load('licenses') : null

export const licenseCommand = new SlashCommandBuilder().setName('license').setDescription('Manage this server\'s bot license')
  .addSubcommand(sub => sub.setName('redeem').setDescription('Use a license key in this server').addStringOption(o => o.setName('key').setDescription('The license key').setRequired(true)))
  .addSubcommand(sub => sub.setName('status').setDescription('Show when this server\'s license runs out'))
  .addSubcommand(sub => sub.setName('generate').setDescription('Bot owners only: make license keys').addIntegerOption(o => o.setName('days').setDescription('How long it lasts once redeemed, leave empty for forever').setMinValue(1).setMaxValue(3650)).addIntegerOption(o => o.setName('count').setDescription('How many keys, defaults to 1').setMinValue(1).setMaxValue(25)).addStringOption(o => o.setName('note').setDescription('Who the keys are for').setMaxLength(100)).addUserOption(o => o.setName('buyer').setDescription('Who paid for them')))
  .addSubcommand(sub => sub.setName('edit').setDescription('Bot owners only: change who a license is for or who paid').addStringOption(o => o.setName('target').setDescription('License key or server id').setRequired(true)).addStringOption(o => o.setName('note').setDescription('Who it\'s for').setMaxLength(100)).addUserOption(o => o.setName('buyer').setDescription('Who paid for it')))
  .addSubcommand(sub => sub.setName('list').setDescription('Bot owners only: show licensed servers and unused keys'))
  .addSubcommand(sub => sub.setName('revoke').setDescription('Bot owners only: delete a key, or every key of a server').addStringOption(o => o.setName('target').setDescription('License key or server id').setRequired(true)))

function saveLicenses() {
  persist('licenses', keys)
  flag('licenses')
}

const newKey = () => Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => letters[crypto.randomInt(letters.length)]).join('')).join('-')
const when = ends => ends === Infinity ? 'never runs out gg' : `${ends > Date.now() ? 'runs out' : 'ran out gg'} <t:${Math.floor(ends / 1000)}:R>`

export const until = guildId => Math.max(0, ...Object.values(keys ?? {}).filter(license => license.guild === guildId).map(license => license.expires ?? Infinity))
export const licensed = guildId => until(guildId) > Date.now()

export function keyLicense(key) {
  const name = key.trim().toUpperCase()
  return keys && Object.hasOwn(keys, name) ? keys[name] : undefined
}

export function makeKeys(days, count, note, by, buyer = '') {
  const made = Array.from({ length: count }, newKey)
  for (const key of made) keys[key] = { days, note, buyer, by, made: Date.now() }
  saveLicenses()
  return made
}

export function revokeLicenses(target) {
  const gone = Object.keys(keys).filter(key => key === target.toUpperCase() || keys[key].guild === target)
  for (const key of gone) delete keys[key]
  if (gone.length) saveLicenses()
  return gone.length
}

export function editLicenses(target, changes) {
  const found = Object.keys(keys).filter(key => key === target.toUpperCase() || keys[key].guild === target)
  for (const key of found) Object.assign(keys[key], changes)
  if (found.length) saveLicenses()
  return found.length
}

const claimed = user => Object.entries(keys ?? {}).filter(([, license]) => license.redeemedBy === user && (license.expires ?? Infinity) > Date.now())
export const canClaim = user => owners.includes(user) || claimed(user).length < claimLimit
export const spareLicense = user => claimed(user).filter(([, license]) => !license.guild).map(([key, { days }]) => ({ key, days }))[0] ?? null

export function claimKey(text, user, guild) {
  const license = keyLicense(text)
  if (!license) throw new Error('that key doesn\'t exist.')
  if (license.guild) throw new Error(license.guild === guild ? 'ts server already used that key.' : 'that key was already used in another server.')
  if (license.redeemedBy && license.redeemedBy !== user) throw new Error('someone else already claimed that key.')
  const ends = guild ? until(guild) : 0
  if (ends === Infinity) throw new Error('ts server already has a license that never runs out.')
  if (!license.redeemedBy && !canClaim(user)) throw new Error(`you can only have ${claimLimit} license for now, and you already claimed one.`)
  if (!license.redeemedBy) Object.assign(license, { redeemedBy: user, redeemed: Date.now() })
  if (guild) Object.assign(license, { guild, expires: license.days ? Math.max(ends, Date.now()) + license.days * day : null })
  saveLicenses()
}

const details = ([key, { days, note = '', buyer = '', by = '', made = null, redeemedBy = '', redeemed = null, expires = null }]) => ({ key, days, note, buyer, by, made, redeemedBy, redeemed, expires })
export const licensesOf = guildId => Object.entries(keys ?? {}).filter(([, license]) => license.guild === guildId).map(details)

export function licenseList() {
  return {
    servers: [...new Set(Object.values(keys).map(license => license.guild).filter(Boolean))].map(id => ({ id, ends: until(id), licenses: licensesOf(id) })),
    unused: Object.entries(keys).filter(([, license]) => !license.guild).map(details)
  }
}

const who = id => /^\d{17,20}$/.test(id) ? `<@${id}>` : id
export const licenseFacts = ({ note, buyer, by, redeemedBy }) => [note && `for ${note}`, buyer && `paid by ${who(buyer)}`, by && (by === 'panel' ? 'made on the panel' : `made by ${who(by)}`), redeemedBy && `claimed by ${who(redeemedBy)}`].filter(Boolean).join(', ')

export function licenseStatus(guildId) {
  const ends = until(guildId)
  const redeem = `ermmm ask the bot owners for a key, then use \`/license redeem\` or claim it on <${panelUrl}>.`
  if (!ends) return `ts server has no license. ${redeem}`
  return `ts server's license ${when(ends)}.${ends > Date.now() ? '' : ` ${redeem}`}`
}

export function startLicenses(client) {
  if (keys) return
  keys = {}
  for (const guild of client.guilds.cache.values()) keys[newKey()] = { days: 0, note: `${guild.name}, had the bot before licenses`, made: Date.now(), guild: guild.id, expires: null }
  saveLicenses()
  console.log(`made the license list, the ${client.guilds.cache.size} server(s) the bot is already in got a license that never runs out`)
}

function redeem(interaction, owner) {
  if (!owner && !interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)) return 'You need the Manage Server permission to redeem a key.'
  try {
    claimKey(interaction.options.getString('key'), interaction.user.id, interaction.guildId)
  } catch (err) {
    return err.message
  }
  return `key redeemed !! ${licenseStatus(interaction.guildId)}`
}

export function license(interaction) {
  const sub = interaction.options.getSubcommand()
  const owner = owners.includes(interaction.user.id)
  if (sub === 'status') return licenseStatus(interaction.guildId)
  if (sub === 'redeem') return redeem(interaction, owner)
  if (!owner) return 'yo only the bot owners can do that big boi'

  if (sub === 'generate') {
    const days = interaction.options.getInteger('days') ?? 0
    const made = makeKeys(days, interaction.options.getInteger('count') ?? 1, interaction.options.getString('note')?.trim() ?? '', interaction.user.id, interaction.options.getUser('buyer')?.id)
    return `${made.length} key(s), each lasts ${days ? `${days} day(s)` : 'forever'} once it's redeemed:\n${made.map(key => `\`${key}\``).join('\n')}`
  }

  if (sub === 'list') {
    const { servers, unused } = licenseList()
    return [
      servers.length ? '**Licensed servers**' : 'No servers have a license.',
      ...servers.flatMap(({ id, ends, licenses }) => [`- ${interaction.client.guilds.cache.get(id)?.name ?? 'Server the bot left'} (\`${id}\`): ${when(ends)}`, ...licenses.map(licenseFacts).filter(Boolean).map(text => `  - ${text}`)]),
      unused.length ? '**Unused keys**' : 'No unused keys.',
      ...unused.map(license => `- \`${license.key}\` ${[license.days ? `${license.days} day(s)` : 'forever', licenseFacts(license)].filter(Boolean).join(', ')}`)
    ].join('\n').slice(0, 2000)
  }

  if (sub === 'edit') {
    const note = interaction.options.getString('note')?.trim()
    const buyer = interaction.options.getUser('buyer')?.id
    if (note === undefined && !buyer) return 'Say what to change with the `note` or `buyer` option.'
    const edited = editLicenses(interaction.options.getString('target').trim(), { ...(note !== undefined && { note }), ...(buyer && { buyer }) })
    return edited ? `Updated ${edited} key(s).` : 'no key or server matches that brudder'
  }

  const gone = revokeLicenses(interaction.options.getString('target').trim())
  return gone ? `Deleted ${gone} key(s).` : 'no key or server matches that brudder'
}
