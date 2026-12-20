import {MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,ContainerBuilder, SectionBuilder, TextDisplayBuilder, ThumbnailBuilder, SeparatorBuilder} from 'discord.js'
import { config, tracked, dryRun, save } from './config.js'
import { ctx } from './ctx.js'
import { tryGh } from './github.js'
import { images, gallery, quote } from './format.js'
import { licensed } from './licenses.js'
import { channelsFor } from './routes.js'
import { discordIdsFor } from './app.js'

export const isOfficial = repo => !ctx.feed && config.officialRepos.some(name => name.toLowerCase() === repo.toLowerCase())

export async function withPings(channel, payload, mention) {
  if (!mention || !channel.guild) return payload
  const users = []
  for (const id of discordIdsFor(mention.logins ?? [])) if (await channel.guild.members.fetch(id).then(() => true, () => false)) users.push(id)
  const roleId = mention.release && (ctx.feed ?? config).releasePing
  const role = roleId && channel.guild.roles.cache.has(roleId) ? roleId : null
  if (!users.length && !role) return payload
  const text = [role && `<@&${role}>`, ...users.map(id => `<@${id}>`)].filter(Boolean).join(' ')
  return { ...payload, components: [...payload.components, new TextDisplayBuilder().setContent(text)], allowedMentions: { users, roles: role ? [role] : [] } }
}

async function send(payload, kind, mention) {
  const ids = {}
  if (dryRun) {
    console.log(JSON.stringify(payload, null, 2))
    return ids
  }
  for (const channelId of channelsFor((ctx.feed ?? config).channels, kind, ctx.repo, ctx.repoInfo.fork && !isOfficial(ctx.repo))) {
    try {
      const channel = await ctx.client.channels.fetch(channelId)
      if (!licensed(channel.guildId) || (ctx.feed && channel.guildId !== ctx.feed.guild)) continue
      ids[channelId] = (await channel.send(await withPings(channel, payload, mention))).id
    } catch (err) {
      console.log(`send failed in ${channelId}: ${err.message}`)
    }
  }
  return ids
}

export function baseCard(base) {
  const container = new ContainerBuilder()
  if (base.color) container.setAccentColor(base.color)
  container.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(base.header)).setThumbnailAccessory(new ThumbnailBuilder().setURL(base.avatar)))
  container.addSeparatorComponents(new SeparatorBuilder())
  for (const block of base.blocks) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(block))
  if (base.diff) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(base.diff))
  if (base.images?.length) container.addMediaGalleryComponents(gallery(base.images))
  if (base.button) container.addActionRowComponents(new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Secondary).setLabel('Show changes').setCustomId(base.button)))
  return container
}

async function render(entry) {
  const { base } = entry
  const container = baseCard(base)
  const done = () => ({ components: [container], flags: MessageFlags.IsComponentsV2 })

  entry.finished = true
  if (entry.prState) {
    if (entry.prState !== 'open') return done()
    const runs = (await tryGh(`/repos/${ctx.repo}/commits/${entry.sha}/check-runs?per_page=100`, ctx.token))?.check_runs ?? []
    if (!runs.length) return done()
    const running = runs.filter(run => run.status !== 'completed').length
    const failed = runs.filter(run => run.status === 'completed' && !['success', 'neutral', 'skipped'].includes(run.conclusion)).length
    const passed = runs.length - running - failed
    entry.finished = !running
    container.addSeparatorComponents(new SeparatorBuilder())
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(['**Checks:**', passed && `✅ ${passed} passed`, failed && `❌ ${failed} failed`, running && `⏳ ${running} running`].filter(Boolean).join(' ')))
    return done()
  }

  const watching = ctx.feed ? ctx.feed.builds.map(name => ({ name })) : tracked
  if (!watching.length) return done()
  const workflows = (await tryGh(`/repos/${ctx.repo}/actions/workflows?per_page=100`, ctx.token))?.workflows ?? []
  const builds = watching.filter(({ name }) => workflows.some(workflow => workflow.name === name))
  if (!builds.length) return done()

  const runs = (await tryGh(`/repos/${ctx.repo}/actions/runs?head_sha=${entry.sha}&per_page=100`, ctx.token))?.workflow_runs ?? []
  const matched = builds.map(({ name }) => runs.find(run => run.name === name))
  const lines = matched.map((run, i) => {
    const status = run?.status !== 'completed' ? '' : run.conclusion === 'success' ? '✅' : '❌'
    return '- ' + [status, builds[i].emoji, builds[i].name].filter(Boolean).join(' ')
  })
  const newest = matched.filter(Boolean).sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
  entry.finished = matched.every(run => run?.status === 'completed')

  container.addSeparatorComponents(new SeparatorBuilder())
  container.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(['**Workflow runs:**', ...lines].join('\n'))).setButtonAccessory(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Go to workflow run').setURL(newest?.html_url ?? base.link)))

  return { components: [container], flags: MessageFlags.IsComponentsV2 }
}

export async function post(key, kind, sha, base, prState, mention) {
  const entry = { sha, base, prState, createdAt: Date.now(), ...(mention?.logins?.length && { mention }) }
  const payload = await render(entry)
  entry.messageIds = await send(payload, kind, mention)
  entry.rendered = JSON.stringify(payload)
  ctx.state.messages[key] = entry
  save()
}

export async function update(key) {
  const entry = ctx.state.messages[key]
  const payload = await render(entry)
  const json = JSON.stringify(payload)
  if (json === entry.rendered) return
  if (dryRun) console.log(`edit ${key}`, JSON.stringify(payload, null, 2))
  else for (const [channelId, messageId] of Object.entries(entry.messageIds)) {
    if (!(channelId in (ctx.feed ?? config).channels)) continue
    try {
      const channel = await ctx.client.channels.fetch(channelId)
      await channel.messages.edit(messageId, { ...await withPings(channel, payload, entry.mention), allowedMentions: { parse: [] } })
    } catch (err) {
      console.log(`edit failed in ${channelId}: ${err.message}`)
    }
  }
  entry.rendered = json
}

export function buildCard({ user, action, heading = ctx.repoName, title, url, body, footer, color, emoji, notes = [] }) {
  const container = new ContainerBuilder()
  if (color) container.setAccentColor(color)
  container.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`${user ? `*${[user.login, action].filter(Boolean).join(' ')}*\n` : ''}## \`${heading}\`\n${emoji ? emoji + ' ' : ''}**[${title}](${url})**`)).setThumbnailAccessory(new ThumbnailBuilder().setURL(user?.avatar_url ?? ctx.repoInfo.owner.avatar_url)))
  if (footer) {
    container.addSeparatorComponents(new SeparatorBuilder())
    const text = `${quote(body)}${notes.map(note => `\n${note}`).join('')}`.slice(0, 3500)
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`${text}\n-# *${footer}*`.trim()))
    if (images(body).length) container.addMediaGalleryComponents(gallery(images(body)))
  }
  return { components: [container], flags: MessageFlags.IsComponentsV2 }
}

export async function notify(options) {
  await send(buildCard(options), options.kind, options.mention)
}
