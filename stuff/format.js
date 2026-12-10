import { MediaGalleryBuilder, MediaGalleryItemBuilder } from 'discord.js'

export function images(text) {
  const urls = [...(text || '').matchAll(/<img[^>]*src="([^"]+)"[^>]*>|!\[[^\]]*\]\(([^)\s]+)[^)]*\)/gi)]
  return urls.map(match => match[1] || match[2]).filter(url => url.startsWith('http')).slice(0, 10)
}

export function gallery(urls) {
  return new MediaGalleryBuilder().addItems(urls.map(url => new MediaGalleryItemBuilder().setURL(url)))
}

export function quote(text) {
  const body = (text || '').replace(/<img[^>]*>|!\[[^\]]*\]\([^)]*\)/gi, '').split('\n').filter(line => !/^co-authored-by:/i.test(line)).join('\n').trim().slice(0, 300)
  return body ? '\n' + body.split('\n').map(line => `> ${line}`).join('\n') : ''
}

export function commitLine(c) {
  const [title, ...rest] = c.commit.message.split('\n')
  const who = c.author ? `[${c.author.login}](${c.author.html_url})` : c.commit.author.name
  const when = Math.floor(new Date(c.commit.author.date) / 1000)
  return `[\`${c.sha.slice(0, 7)}\`](${c.html_url}) ${title.slice(0, 100)}${quote(rest.join('\n'))}\n-# *${who} committed <t:${when}:R>*`
}

export function reviewNote(c) {
  const line = c.line ?? c.original_line
  const start = c.start_line ?? c.original_start_line ?? line
  const replaced = c.diff_hunk.split('\n').slice(-(line - start + 1 || 1)).map(text => `- ${text.slice(1)}`)
  let body = c.body.replace(/\r\n/g, '\n').replace(/```suggestion\n([\s\S]*?)```/g, (_, added) => ['```diff', ...replaced, ...added.replace(/\n$/, '').split('\n').map(text => `+ ${text}`), '```'].join('\n'))
  if (body.length > 400) body = body.slice(0, 400) + '…'
  if ((body.match(/```/g) ?? []).length % 2) body += '\n```'
  return `**\`${c.path}\`**${line ? ` line ${line}` : ''}\n${body}`
}

export function by(user, verb, time) {
  return `[${user.login}](https://github.com/${user.login}) ${verb} <t:${Math.floor(new Date(time) / 1000)}:R>`
}
