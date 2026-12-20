import { config, store, allChannels, homeGuild } from './config.js'
import { ctx } from './ctx.js'
import { gh } from './github.js'
import { feeds, connected, feedToken } from './feeds.js'

const same = (a, b) => a.toLowerCase() === b.toLowerCase()

export function homeGuilds() {
  return new Set([homeGuild, ...allChannels().map(id => ctx.client?.channels.cache.get(id)?.guildId).filter(Boolean)])
}

export function guildRepos(guild) {
  return [...(feeds[guild]?.repos ?? []), ...(homeGuilds().has(guild) ? Object.keys(store.repos) : [])]
}

export async function openRepo(guild, repo) {
  const feed = feeds[guild]
  if (connected(feed) && feed.repos.some(name => same(name, repo))) {
    const token = await feedToken(feed)
    return { info: await gh(`/repos/${repo}`, token), token, rules: feed }
  }
  const info = await gh(`/repos/${repo}`)
  const home = homeGuilds().has(guild) && Object.keys(store.repos).some(name => same(name, info.full_name))
  if (info.private && !home) throw new Error(`github 404 on /repos/${repo}`)
  return { info, rules: home ? config : feed ?? config }
}
