import { SlashCommandBuilder, ChannelType } from 'discord.js'
import { config, homeGuild, saveConfig } from './config.js'
import { gh } from './github.js'
import { feedOf, connected, feedToken, findRepo, trackIn, install, canSend } from './feeds.js'
import { appReady } from './app.js'
import { addRoute, repoName } from './routes.js'
import { homeRepos, wake } from './poll.js'

const same = (a, b) => a.toLowerCase() === b.toLowerCase()
export const trackCommand = new SlashCommandBuilder().setName('track').setDescription('Post a repo\'s commits and pull requests in this channel').addStringOption(o => o.setName('link').setDescription('The link of the repo').setRequired(true))

async function trackHome(name, channel) {
  const info = await gh(`/repos/${name}`).catch(() => null)
  if (!info) throw new Error(`GitHub can't find ${name}, or the bot's token can't see it.`)
  const repo = info.full_name
  if (!config.repos.some(entry => same(entry, repo) || same(entry, repo.split('/')[0]))) config.repos.push(repo)
  const excluded = config.excludedRepos.findIndex(entry => same(entry, repo))
  if (excluded !== -1) config.excludedRepos.splice(excluded, 1)
  for (const kind of ['commits', 'pulls']) addRoute(config.channels, channel.id, kind, repo)
  saveConfig()
  return repo
}

export async function track(interaction, staff) {
  const name = repoName(interaction.options.getString('link'))
  if (!name?.includes('/')) return 'Paste the link of a repo, like https://github.com/CodenameCrew/CodenameEngine.'
  const { guildId, channel } = interaction
  if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) return 'Run this in the text channel you want the updates in.'

  const home = guildId === homeGuild || (staff && homeRepos.some(repo => same(repo, name)))
  let repo
  if (home) repo = await trackHome(name, channel)
  else {
    const feed = feedOf(guildId)
    if (!connected(feed)) return appReady() ? install(interaction, { repo: name, channel: channel.id }) : 'Connect GitHub first with `/github token`, then run this again.'
    repo = await findRepo(name, await feedToken(feed))
    trackIn(feed, repo, channel.id)
  }
  wake(repo)
  return `Done! New commits and pull requests from \`${repo}\` get posted in ${channel}.${canSend(channel, interaction)} Add more kinds of updates with \`${home ? '/feed add' : '/github channel add'}\` or on the panel.`
}
