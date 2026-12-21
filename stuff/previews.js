import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js'
import { config } from './config.js'
import { gh, ghText } from './github.js'
import { licensed } from './licenses.js'
import { feeds } from './feeds.js'
import { guildRepos, openRepo } from './access.js'
import { withDiff, smallChange } from './diff.js'
import { repoName } from './routes.js'
import { baseCard } from './messages.js'
import { quote, by, commitLine, changes, prFacts } from './format.js'

const green = 0x238636
const red = 0xda3633
const purple = 0x8957e5
const gray = 0x6e7681
const recent = new Map()
const languages = { js: 'js', mjs: 'js', ts: 'ts', hx: 'haxe', hxs: 'haxe', hsc: 'haxe', hscript: 'haxe', lua: 'lua', py: 'py', json: 'json', xml: 'xml', html: 'html', css: 'css', cpp: 'cpp', c: 'c', h: 'cpp', hpp: 'cpp', cs: 'cs', java: 'java', md: 'md', yml: 'yaml', yaml: 'yaml', sh: 'sh', bat: 'bat', glsl: 'glsl', frag: 'glsl', vert: 'glsl', rs: 'rust', go: 'go' }
const withoutCode = text => text.replace(/```[\s\S]*?```|`[^`]*`|<https?:\/\/[^>\s]+>/g, ' ')

async function pullCard({ info, token, rules }, number) {
  const pr = await gh(`/repos/${info.full_name}/pulls/${number}`, token)
  const status = pr.merged_at ? 'Merged' : pr.state === 'closed' ? 'Closed' : pr.draft ? 'Draft' : 'Open'
  const files = smallChange(pr.changed_files, pr.additions + pr.deletions) ? await gh(`/repos/${info.full_name}/pulls/${number}/files`, token).catch(() => []) : []
  return baseCard(withDiff({
    color: pr.merged_at ? purple : pr.state === 'closed' ? red : pr.draft ? gray : green,
    avatar: pr.user.avatar_url,
    header: `## \`${info.full_name}\`\n**[Pull request #${pr.number}](${pr.html_url})** · ${status}`,
    blocks: [`**[${pr.title}](${pr.html_url})**${quote(pr.body)}\n${prFacts(pr)}\n-# *${by(pr.user, 'opened', pr.created_at)}*`]
  }, info, `#${pr.number}`, files, rules))
}

async function issueCard(repo, number) {
  const issue = await gh(`/repos/${repo.info.full_name}/issues/${number}`, repo.token)
  if (issue.pull_request) return pullCard(repo, number)
  const closed = issue.state === 'closed'
  const facts = [
    issue.labels.length && `Labels: ${issue.labels.map(label => label.name).join(', ')}`,
    issue.assignees?.length && `Assigned to ${issue.assignees.map(user => user.login).join(', ')}`,
    issue.comments && `${issue.comments} comment${issue.comments === 1 ? '' : 's'}`
  ].filter(Boolean).map(line => `-# ${line}\n`).join('')
  return baseCard({
    color: !closed ? green : issue.state_reason === 'not_planned' ? gray : purple,
    avatar: issue.user.avatar_url,
    header: `## \`${repo.info.full_name}\`\n**[Issue #${issue.number}](${issue.html_url})** · ${closed ? `Closed as ${(issue.state_reason ?? 'completed').replace('_', ' ')}` : 'Open'}`,
    blocks: [`**[${issue.title}](${issue.html_url})**${quote(issue.body)}\n${facts}-# *${by(issue.user, 'opened', issue.created_at)}*`]
  })
}

async function commitCard({ info, token, rules }, sha) {
  const commit = await gh(`/repos/${info.full_name}/commits/${sha}`, token)
  const base = {
    avatar: commit.author?.avatar_url ?? info.owner.avatar_url,
    header: `## \`${info.full_name}\`\n**[Commit ${commit.sha.slice(0, 7)}](${commit.html_url})**${changes(commit.files)}`,
    blocks: [commitLine(commit)]
  }
  return baseCard(commit.files?.length ? withDiff(base, info, commit.sha, commit.files, rules) : base)
}

async function codeCard({ info, token }, ref, path, from, to) {
  const text = await ghText(`/repos/${info.full_name}/contents/${path}?ref=${encodeURIComponent(ref)}`, token)
  const last = Math.min(to, from + 29)
  const lines = text.split('\n').slice(from - 1, last)
  if (!lines.length) return null
  const code = lines.join('\n').replace(/```/g, '`​``').slice(0, 1800)
  const url = `${info.html_url}/blob/${ref}/${path}#L${from}${last > from ? `-L${last}` : ''}`
  return baseCard({
    avatar: info.owner.avatar_url,
    header: `## \`${info.full_name}\`\n**[${decodeURIComponent(path)}](${url})** · ${last > from ? `lines ${from}-${last}` : `line ${from}`}`,
    blocks: [`\`\`\`${languages[path.split('.').pop().toLowerCase()] ?? ''}\n${code}\n\`\`\``]
  })
}

function findLinks(text, guild) {
  const clean = withoutCode(text).replace(/\|\|[\s\S]*?\|\|/g, ' ')
  const found = []
  for (const match of clean.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues|commit|blob)\/([^\s?#]+)(?:\?[^\s#]*)?(?:#L(\d+)(?:-L(\d+))?)?/g)) {
    const [, repo, type, rest, from, to] = match
    if (type === 'blob') {
      const [ref, ...path] = rest.split('/')
      if (from && path.length) found.push({ repo, key: match[0], make: open => codeCard(open, ref, path.join('/'), Number(from), Number(to ?? from)) })
    } else if (type === 'commit' && /^[0-9a-f]{7,40}$/i.test(rest)) found.push({ repo, key: `${repo}@${rest}`, make: open => commitCard(open, rest) })
    else if (/^\d+/.test(rest)) {
      const number = rest.match(/^\d+/)[0]
      found.push({ repo, key: `${repo}#${number}`, make: open => type === 'pull' ? pullCard(open, number) : issueCard(open, number) })
    }
  }
  const short = Object.fromEntries(guildRepos(guild).map(name => [name.split('/')[1].toLowerCase(), name]))
  for (const match of clean.matchAll(/(?<![\w/.:#-])([\w.-]+\/)?([\w.-]+)#(\d+)\b/g)) {
    const [, owner, name, number] = match
    const repo = owner ? `${owner}${name}` : short[name.toLowerCase()]
    if (repo) found.push({ repo, key: `${repo}#${number}`, make: open => issueCard(open, number) })
  }
  return [...new Map(found.map(item => [item.key.toLowerCase(), item])).values()]
}

function canHideEmbeds(message, shown) {
  const links = withoutCode(message.content).match(/https?:\/\/(?:(?!https?:\/\/)\S)+/g) ?? []
  return links.length > 0 && links.every(link => findLinks(link, message.guildId).some(item => shown.has(item.key.toLowerCase()))) && !!message.channel.permissionsFor(message.client.user)?.has(PermissionFlagsBits.ManageMessages)
}

export async function previewMessage(message) {
  if (message.author.bot || !message.inGuild() || !message.content) return
  const feed = feeds[message.guildId]
  if (!(feed ? feed.previews : config.previews) || !licensed(message.guildId)) return
  for (const [key, time] of recent) if (Date.now() - time > 120000) recent.delete(key)
  const fresh = findLinks(message.content, message.guildId).filter(item => !recent.has(`${message.channelId} ${item.key.toLowerCase()}`)).slice(0, 3)
  if (!fresh.length) return
  const cards = []
  const shown = new Set()
  for (const item of fresh) {
    recent.set(`${message.channelId} ${item.key.toLowerCase()}`, Date.now())
    const card = await openRepo(message.guildId, item.repo).then(item.make).catch(() => null)
    if (!card) continue
    cards.push(card)
    shown.add(item.key.toLowerCase())
  }
  if (!cards.length) return
  const reply = await message.reply({ components: cards, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [], repliedUser: false } }).catch(err => console.log(`preview failed in ${message.channelId}: ${err.message}`))
  if (reply && canHideEmbeds(message, shown)) await message.suppressEmbeds().catch(err => console.log(`hiding embeds failed in ${message.channelId}: ${err.message}`))
}

const repoOption = o => o.setName('repo').setDescription('owner/repo, defaults to this server\'s first repo').setAutocomplete(true)
export const lookupCommand = new SlashCommandBuilder().setName('lookup').setDescription('Show a pull request, issue or commit from GitHub')
  .addSubcommand(sub => sub.setName('pr').setDescription('Show a pull request').addIntegerOption(o => o.setName('number').setDescription('The pull request number').setRequired(true).setMinValue(1)).addStringOption(repoOption))
  .addSubcommand(sub => sub.setName('issue').setDescription('Show an issue').addIntegerOption(o => o.setName('number').setDescription('The issue number').setRequired(true).setMinValue(1)).addStringOption(repoOption))
  .addSubcommand(sub => sub.setName('commit').setDescription('Show a commit').addStringOption(o => o.setName('sha').setDescription('The commit hash or link').setRequired(true)).addStringOption(repoOption))

export async function lookup(interaction) {
  const sub = interaction.options.getSubcommand()
  const typed = interaction.options.getString('repo')?.trim()
  const hash = interaction.options.getString('sha')?.trim()
  const link = hash?.match(/github\.com\/([\w.-]+\/[\w.-]+)\/commit\/([0-9a-f]+)/i)
  const repo = link ? link[1] : typed ? repoName(typed) : guildRepos(interaction.guildId)[0]
  if (!repo?.includes('/')) return 'Pick a repo with the `repo` option, like CodenameCrew/CodenameEngine.'
  const sha = link ? link[2] : hash
  if (sub === 'commit' && !/^[0-9a-f]{4,40}$/i.test(sha)) return 'That doesn\'t look like a commit hash or link.'
  const opened = await openRepo(interaction.guildId, repo)
  const number = interaction.options.getInteger('number')
  const card = sub === 'commit' ? await commitCard(opened, sha) : sub === 'pr' ? await pullCard(opened, number) : await issueCard(opened, number)
  return { components: [card], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }
}
