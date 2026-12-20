import { MediaGalleryBuilder, MediaGalleryItemBuilder } from 'discord.js'

export function images(text) {
  const urls = [...(text || '').matchAll(/<img[^>]*src="([^"]+)"[^>]*>|!\[[^\]]*\]\(([^)\s]+)[^)]*\)/gi)]
  return urls.map(match => match[1] || match[2]).filter(url => url.startsWith('http')).slice(0, 10)
}

export function gallery(urls) {
  return new MediaGalleryBuilder().addItems(urls.map(url => new MediaGalleryItemBuilder().setURL(url)))
}

export function quote(text) {
  const body = (text || '').replace(/<img[^>]*>|!\[[^\]]*\]\([^)]*\)/gi, '').split('\n').filter(line => !/^co-authored-by:|^\(cherry picked from commit /i.test(line)).join('\n').trim().slice(0, 300)
  return body ? '\n' + body.split('\n').map(line => `> ${line}`).join('\n') : ''
}

export function pickedBy(c) {
  const { author, committer, message } = c.commit
  if (!committer || c.committer?.login === 'web-flow' || committer.name === 'GitHub') return ''
  const name = c.committer?.login ?? committer.name
  const sameUser = c.author && c.committer ? c.author.login === c.committer.login : author.name === committer.name || author.email === committer.email
  return !sameUser || /^\(cherry picked from commit /im.test(message) ? name : ''
}

export function commitLine(c, picks = true) {
  const [title, ...rest] = c.commit.message.split('\n')
  const who = c.author ? `[${c.author.login}](${c.author.html_url})` : c.commit.author.name
  const when = Math.floor(new Date(c.commit.author.date) / 1000)
  return `[\`${c.sha.slice(0, 7)}\`](${c.html_url}) ${title.slice(0, 100)}${quote(rest.join('\n'))}\n-# *${who} committed <t:${when}:R>${picks && pickedBy(c) ? ` · cherry-picked by ${pickedBy(c)}` : ''}*`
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

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

export function changes(files) {
  if (!files?.length) return ''
  const added = files.reduce((sum, file) => sum + file.additions, 0)
  const removed = files.reduce((sum, file) => sum + file.deletions, 0)
  return `\n-# ${plural(files.length, 'file')} changed, +${added} −${removed}`
}

export function prFacts(pr) {
  const linked = [...new Set([...(pr.body ?? '').matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)/gi)].map(match => `#${match[1]}`))]
  return [
    pr.additions !== undefined && `+${pr.additions} −${pr.deletions} in ${plural(pr.changed_files, 'file')}, ${plural(pr.commits, 'commit')}`,
    `\`${pr.base.ref}\` ← \`${pr.head.label}\`${pr.draft ? ' · Draft' : ''}`,
    pr.labels.length && `Labels: ${pr.labels.map(label => label.name).join(', ')}`,
    pr.requested_reviewers?.length && `Waiting on: ${pr.requested_reviewers.map(user => user.login).join(', ')}`,
    linked.length && `Closes ${linked.join(', ')}`
  ].filter(Boolean).map(line => `-# ${line}`).join('\n')
}

export function assets(release) {
  const size = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`
  const list = release.assets ?? []
  return [...list.slice(0, 5).map(asset => `- [${asset.name}](${asset.browser_download_url}) · ${size(asset.size)}`), ...(list.length > 5 ? [`-# and ${list.length - 5} more file(s)`] : [])]
}
