import { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, MessageFlags } from 'discord.js'
import { config, store, save, dryRun } from './config.js'
import { ctx } from './ctx.js'
import { tryGh } from './github.js'
import { licensed } from './licenses.js'
import { activeFeeds, feedToken } from './feeds.js'
import { withPings } from './messages.js'
import { hiddenUser, hiddenLabels, skippedCommit } from './filters.js'

const day = 24 * 60 * 60 * 1000
const periods = { daily: day, weekly: 7 * day }
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`
const link = item => `[#${item.number} ${item.title.slice(0, 80)}](${item.html_url})`

async function summary(repo, token, since, rules) {
  const iso = new Date(since).toISOString()
  const [info, commits, closed, issueList, releases, open] = await Promise.all([
    tryGh(`/repos/${repo}`, token),
    tryGh(`/repos/${repo}/commits?since=${iso}&per_page=100`, token),
    tryGh(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100`, token),
    tryGh(`/repos/${repo}/issues?state=all&since=${iso}&per_page=100`, token),
    tryGh(`/repos/${repo}/releases?per_page=10`, token),
    tryGh(`/repos/${repo}/pulls?state=open&per_page=100`, token)
  ])
  if (!info) return null
  const after = time => !!time && new Date(time) >= since
  const shown = item => !hiddenUser(item.user, rules) && !hiddenLabels(item.labels, rules)
  const pulls = (open ?? []).filter(shown)
  const merged = (closed ?? []).filter(pr => after(pr.merged_at) && shown(pr))
  const opened = pulls.filter(pr => after(pr.created_at))
  const issues = (issueList ?? []).filter(issue => !issue.pull_request && shown(issue))
  const newIssues = issues.filter(issue => after(issue.created_at))
  const closedIssues = issues.filter(issue => after(issue.closed_at))
  const commitCount = (commits ?? []).filter(commit => !skippedCommit(commit, rules)).length
  const released = (releases ?? []).filter(release => !release.draft && after(release.published_at))
  const review = pulls.filter(pr => !pr.draft && pr.requested_reviewers.length)
  const quiet = pulls.filter(pr => !pr.draft && !review.includes(pr) && Date.now() - new Date(pr.updated_at) > 7 * day)

  const counts = (name, parts) => {
    const shown = parts.filter(([count]) => count).map(([count, verb]) => `${count} ${verb}`)
    return shown.length && `- ${name}: ${shown.join(', ')}`
  }
  const lines = [
    commitCount && `- ${commitCount === 100 ? '100+ commits' : plural(commitCount, 'commit')} on \`${info.default_branch}\``,
    counts('Pull requests', [[merged.length, 'merged'], [opened.length, 'opened']]),
    counts('Issues', [[newIssues.length, 'opened'], [closedIssues.length, 'closed']]),
    ...released.map(release => `- Released [${release.name || release.tag_name}](${release.html_url})`),
    ...(review.length ? ['**Waiting for review**', ...review.slice(0, 5).map(pr => `- ${link(pr)} · ${pr.requested_reviewers.map(user => user.login).join(', ')}`)] : []),
    ...(quiet.length ? ['**No updates for a week**', ...quiet.slice(0, 5).map(pr => `- ${link(pr)} by ${pr.user.login}`)] : [])
  ].filter(Boolean)
  if (!lines.length) return null
  return {
    text: [`### [\`${info.full_name}\`](${info.html_url})`, ...lines].join('\n'),
    logins: [...review.flatMap(pr => pr.requested_reviewers.map(user => user.login)), ...quiet.map(pr => pr.user.login)]
  }
}

async function sendDigest({ every, channel: channelId, guild }, since, parts) {
  const container = new ContainerBuilder().setAccentColor(0x238636)
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${every === 'daily' ? 'Daily' : 'Weekly'} digest\n-# Since <t:${Math.floor(since / 1000)}:f>`))
  container.addSeparatorComponents(new SeparatorBuilder())
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(parts.length ? parts.map(part => part.text).join('\n\n').slice(0, 3700) : 'Nothing new in your repos.'))
  const payload = { components: [container], flags: MessageFlags.IsComponentsV2 }
  if (dryRun) return console.log(JSON.stringify(payload, null, 2))
  const channel = await ctx.client.channels.fetch(channelId)
  if ((guild && channel.guildId !== guild) || !licensed(channel.guildId)) return
  await channel.send(await withPings(channel, payload, { logins: [...new Set(parts.flatMap(part => part.logins))] }))
}

export async function digests(home) {
  const due = []
  if (config.digest.every && config.digest.channel && home.length) due.push({ key: 'home', ...config.digest, names: home, rules: config })
  for (const feed of activeFeeds()) if (feed.digest.every && feed.digest.channel) due.push({ key: feed.guild, ...feed.digest, guild: feed.guild, names: feed.repos, rules: feed, feed })
  const last = store.digests ??= {}
  for (const item of due) {
    if (!periods[item.every]) continue
    if (!last[item.key]) {
      last[item.key] = Date.now()
      save()
      continue
    }
    if (Date.now() - last[item.key] < periods[item.every]) continue
    const since = last[item.key]
    last[item.key] = Date.now()
    save()
    try {
      const token = item.feed ? await feedToken(item.feed) : undefined
      const parts = []
      for (const name of item.names) {
        const part = await summary(name, token, since, item.rules)
        if (part) parts.push(part)
      }
      await sendDigest(item, since, parts)
    } catch (err) {
      console.log(`digest failed for ${item.guild ?? 'codename'}: ${err.message}`)
    }
  }
}
