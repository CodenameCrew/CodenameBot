import { config, dryRun, save } from './config.js'
import { ctx } from './ctx.js'
import { gh } from './github.js'

const forumsOf = () => ctx.feed ? ctx.feed.forums : config.forums

function labelIds(forumName, labels) {
  const known = forumsOf()[forumName]?.labels ?? {}
  return labels.map(name => known[name]).filter(Boolean)
}

async function getThread(key) {
  const entry = ctx.state.threads[key]
  if (dryRun || !entry || entry.done) return
  try {
    return await ctx.client.channels.fetch(entry.id)
  } catch (err) {
    if (err.code === 10003) delete ctx.state.threads[key]
    console.log(`thread failed in ${entry.id}: ${err.message}`)
  }
}

export async function openThread(key, forumName, name, payload, labels = []) {
  const channel = forumsOf()[forumName]?.channel
  if (!channel || ctx.state.threads[key]) return
  if (dryRun) {
    console.log(`thread ${key}: ${name}`, JSON.stringify(payload, null, 2))
    return
  }
  try {
    const forum = await ctx.client.channels.fetch(channel)
    if (ctx.feed && forum.guildId !== ctx.feed.guild) return
    const thread = await forum.threads.create({ name: name.slice(0, 100), message: payload, appliedTags: labelIds(forumName, labels).slice(0, 5) })
    ctx.state.threads[key] = { id: thread.id, forum: forumName, done: false, labels: [...labels].sort().join(',') }
    save()
  } catch (err) {
    console.log(`thread failed in ${channel}: ${err.message}`)
  }
}

export async function syncTags(key, labels) {
  const entry = ctx.state.threads[key]
  const joined = [...labels].sort().join(',')
  if (!entry || entry.done || (entry.labels ?? '') === joined) return
  const thread = await getThread(key)
  if (!thread) return
  try {
    if (thread.archived) await thread.edit({ archived: false })
    await thread.setAppliedTags(labelIds(entry.forum, labels).slice(0, 5))
    entry.labels = joined
    save()
  } catch (err) {
    console.log(`thread failed in ${thread.id}: ${err.message}`)
  }
}

export async function postInThread(key, payload) {
  const thread = await getThread(key)
  if (!thread) return
  try {
    if (thread.archived) await thread.edit({ archived: false })
    await thread.send(payload)
  } catch (err) {
    console.log(`thread failed in ${thread.id}: ${err.message}`)
  }
}

export async function closeThread(key, payload, statusTag) {
  const thread = await getThread(key)
  if (!thread) return
  const entry = ctx.state.threads[key]
  const tags = forumsOf()[entry.forum]?.tags ?? {}
  const statusIds = Object.values(tags)
  entry.done = true
  save()
  try {
    if (thread.archived) await thread.edit({ archived: false })
    await thread.send(payload)
    await thread.edit({
      appliedTags: [...thread.appliedTags.filter(id => !statusIds.includes(id)).slice(0, 4), tags[statusTag]].filter(Boolean),
      archived: true,
      locked: true
    })
  } catch (err) {
    console.log(`thread failed in ${thread.id}: ${err.message}`)
  }
}

export async function prepareForums(forums, names, token) {
  const labels = new Map()
  for (const name of names) {
    try {
      for (const label of await gh(`/repos/${name}/labels?per_page=100`, token)) labels.set(label.name.toLowerCase(), label.name)
    } catch (err) {
      console.log(`labels failed for ${name}: ${err.message}`)
    }
  }

  const lines = []
  for (const [forumName, forumConfig] of Object.entries(forums)) {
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
      lines.push(`- **${forumName}**: ${adding.length} tag(s) created` + (missing.length > room ? `, ${missing.length - room} skipped (forums max out at 20 tags)` : ''))
    } catch (err) {
      lines.push(`- **${forumName}**: tags failed, ${err.code === 50013 ? 'I need the Manage Channels permission on that forum to make tags. Threads still work without them.' : err.message}`)
    }
  }
  return { lines, labels: labels.size }
}
