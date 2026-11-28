import { Events } from 'discord.js'
import { config, store, save } from './config.js'

const links = store.bugLinks ??= {}

function mapTags(thread, forum) {
  const names = thread.appliedTags.map(id => thread.parent.availableTags.find(tag => tag.id === id)?.name.toLowerCase())
  return forum.availableTags.filter(tag => names.includes(tag.name.toLowerCase())).map(tag => tag.id).slice(0, 5)
}

function payload(message) {
  const limit = 8 * 1024 * 1024
  const files = [...message.attachments.values()]
  const tooBig = files.filter(file => file.size > limit).map(file => file.url)
  return {
    embeds: [{
      author: { name: message.member?.displayName ?? message.author.username, icon_url: message.author.displayAvatarURL() },
      description: [message.content, ...tooBig].filter(Boolean).join('\n').slice(0, 4096),
      footer: { text: message.guild.name },
      timestamp: message.createdAt.toISOString()
    }],
    files: files.filter(file => file.size <= limit).map(file => file.url)
  }
}

export function setupBugSync(client) {
  client.once(Events.ClientReady, async () => {
    for (const id of Object.keys(links)) await client.channels.fetch(id).catch(() => {})
  })

  client.on(Events.ThreadCreate, async (thread, newlyCreated) => {
    const { publicForum, devForum } = config.bugSync ?? {}
    if (!publicForum || !devForum || !newlyCreated || thread.ownerId === client.user.id) return
    const target = thread.parentId === publicForum ? devForum : thread.parentId === devForum ? publicForum : null
    if (!target) return
    try {
      // starter message can lag behind the thread event
      await new Promise(resolve => setTimeout(resolve, 1000))
      const forum = await client.channels.fetch(target)
      const starter = await thread.fetchStarterMessage()
      const mirror = await forum.threads.create({ name: thread.name, message: payload(starter), appliedTags: mapTags(thread, forum) })
      links[thread.id] = mirror.id
      links[mirror.id] = thread.id
      save()
    } catch (err) {
      console.log(`bug sync create failed for ${thread.id}: ${err.message}`)
    }
  })

  client.on(Events.MessageCreate, async message => {
    const mirrorId = links[message.channelId]
    if (!mirrorId || message.author.id === client.user.id || message.id === message.channelId) return
    if (!message.content && !message.attachments.size) return
    try {
      const mirror = await client.channels.fetch(mirrorId)
      if (mirror.archived) await mirror.setArchived(false)
      await mirror.send(payload(message))
    } catch (err) {
      console.log(`bug sync message failed in ${mirrorId}: ${err.message}`)
    }
  })

  client.on(Events.ThreadUpdate, async (oldThread, thread) => {
    const mirrorId = links[thread.id]
    if (!mirrorId) return
    try {
      const mirror = await client.channels.fetch(mirrorId)
      const tags = mapTags(thread, mirror.parent)
      const changes = {}
      if (mirror.name !== thread.name) changes.name = thread.name
      if (mirror.archived !== thread.archived) changes.archived = thread.archived
      if (mirror.locked !== thread.locked) changes.locked = thread.locked
      if ([...mirror.appliedTags].sort().join() !== [...tags].sort().join()) changes.appliedTags = tags
      if (Object.keys(changes).length) await mirror.edit(changes)
    } catch (err) {
      console.log(`bug sync update failed in ${mirrorId}: ${err.message}`)
    }
  })

  client.on(Events.ThreadDelete, thread => {
    const mirrorId = links[thread.id]
    if (!mirrorId) return
    delete links[thread.id]
    delete links[mirrorId]
    save()
  })
}
