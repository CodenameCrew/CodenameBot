import { ContainerBuilder, TextDisplayBuilder, MessageFlags } from 'discord.js'
import { gh } from './github.js'
import { openRepo } from './access.js'

const esc = '\u001b'
const colors = { '+': 32, '-': 31, '@': 34 }
const pageSize = 3800
const maxPages = 5
const paint = line => colors[line[0]] ? `${esc}[${colors[line[0]]}m${line}${esc}[0m` : line
const block = lines => `\`\`\`ansi\n${lines.join('\n')}\n\`\`\``
const patchLines = file => file.patch.replace(/```/g, '`​``').split('\n').filter(line => !line.startsWith('\\')).map(line => paint(line.slice(0, 180)))
const title = file => `**\`${file.previous_filename ? `${file.previous_filename} → ` : ''}${file.filename}\`** ${file.status === 'removed' ? 'deleted' : `+${file.additions} −${file.deletions}`}`

export const showsCode = (rules, info) => rules.diffs === 'all' || (rules.diffs === 'public' && !info.private)
export const smallChange = (files, lines) => files <= 3 && lines <= 20

function inlineDiff(files, room) {
  const lines = files.reduce((sum, file) => sum + file.additions + file.deletions, 0)
  if (!files.length || !smallChange(files.length, lines) || files.some(file => !file.patch)) return ''
  const text = files.map(file => `${title(file)}\n${block(patchLines(file))}`).join('\n')
  return text.length <= room ? text : ''
}

export function withDiff(base, info, spec, files, rules) {
  if (!showsCode(rules, info)) return base
  const diff = inlineDiff(files, Math.min(1800, 3400 - base.header.length - base.blocks.join('').length))
  if (diff) return { ...base, diff }
  const button = `diff:${info.full_name}:${spec}`
  return button.length <= 100 ? { ...base, button } : base
}

export function diffPages(files) {
  const pages = ['']
  const add = text => {
    if (pages.at(-1).length + text.length + 1 > pageSize) pages.push('')
    pages[pages.length - 1] += `${pages.at(-1) && '\n'}${text}`
  }
  for (const file of files) {
    if (!file.patch) {
      add(`${title(file)}\n-# ${file.status === 'renamed' ? 'Only the name changed.' : 'No text to show, it\'s a binary or too big.'}`)
      continue
    }
    let part = []
    let size = 0
    const flush = () => {
      if (part.length) add(`${title(file)}\n${block(part)}`)
      part = []
      size = 0
    }
    for (const line of patchLines(file)) {
      if (size + line.length + 1 > pageSize - 700) flush()
      part.push(line)
      size += line.length + 1
    }
    flush()
  }
  return pages.filter(Boolean)
}

async function changedFiles(name, spec, token) {
  if (spec.startsWith('#')) return gh(`/repos/${name}/pulls/${spec.slice(1)}/files?per_page=100`, token)
  return (await gh(`/repos/${name}/${spec.includes('...') ? 'compare' : 'commits'}/${spec}`, token)).files ?? []
}

export async function showDiff(interaction) {
  const [, repo, spec] = interaction.customId.split(':')
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const { info, token, rules } = await openRepo(interaction.guildId, repo)
  if (!showsCode(rules, info)) return interaction.editReply('Code changes are turned off for this repo.')
  const pages = diffPages(await changedFiles(info.full_name, spec, token))
  if (!pages.length) return interaction.editReply('Nothing changed in the files.')
  const url = `${info.html_url}/${spec.startsWith('#') ? `pull/${spec.slice(1)}/files` : `${spec.includes('...') ? 'compare' : 'commit'}/${spec}`}`
  for (const [i, page] of pages.slice(0, maxPages).entries()) {
    const more = pages.length > maxPages && i === maxPages - 1
    const container = new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`${page}${more ? `\n-# That's not all of it, [see the rest on GitHub](${url})` : ''}`))
    if (i) await interaction.followUp({ components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral })
    else await interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 })
  }
}
