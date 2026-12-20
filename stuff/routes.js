export const kinds = {
  commits: 'Commits',
  pulls: 'Pull requests',
  issues: 'Issues',
  comments: 'Comments',
  releases: 'Releases',
  branches: 'Branches and tags',
  actions: 'Workflow runs',
  stars: 'Stars and forks',
  other: 'Wiki and collaborators'
}
export const allKinds = Object.keys(kinds)
export const forks = '*forks'

const same = (a, b) => a.toLowerCase() === b.toLowerCase()
const keyOf = (map, name) => Object.keys(map).find(key => same(key, name))
const own = (map, name) => map[keyOf(map, name)]

export const kindsFor = (repos, repo, fork) => own(repos, repo) ?? (fork ? repos[forks] : undefined) ?? own(repos, repo.split('/')[0]) ?? repos['*'] ?? []
export const channelsFor = (channels, kind, repo, fork) => Object.keys(channels).filter(id => kindsFor(channels[id], repo, fork).includes(kind))
export const branchesFor = (branches, repo) => own(branches, repo) ?? branches['*'] ?? []

export function repoName(text) {
  const path = text.trim().replace(/^git@github\.com:/i, '').replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '').split(/[?#]/)[0].replace(/^orgs\/([^/]+).*$/i, '$1')
  const name = path.split('/').filter(Boolean).slice(0, 2).join('/').replace(/\.git$/i, '')
  return /^[a-z\d][\w-]*(\/[\w.-]+)?$/i.test(name) ? name : null
}

function tidy(channels, id) {
  const repos = channels[id]
  for (const name of Object.keys(repos)) {
    if (repos[name].length) continue
    delete repos[name]
    if (kindsFor(repos, name).length) repos[name] = []
  }
  if (!Object.keys(repos).length) delete channels[id]
}

export function addRoute(channels, id, kind, repo = '*') {
  const repos = channels[id] ??= {}
  const key = keyOf(repos, repo) ?? repo
  repos[key] ??= repo === '*' ? [] : [...kindsFor(repos, repo)]
  const names = repo === '*' ? Object.keys(repos).filter(name => name === '*' || repos[name].length) : [key]
  for (const name of names) repos[name] = allKinds.filter(item => !kind || item === kind || repos[name].includes(item))
}

export function removeRoute(channels, id, kind, repo) {
  const repos = channels[id]
  if (!repos) return
  if (!repo && !kind) return delete channels[id]
  const names = repo ? [keyOf(repos, repo) ?? repo] : Object.keys(repos)
  for (const name of names) repos[name] = kind ? kindsFor(repos, name).filter(item => item !== kind) : []
  tidy(channels, id)
}

export function dropRepos(channels, keep) {
  for (const id of Object.keys(channels)) {
    for (const name of Object.keys(channels[id])) if (!name.startsWith('*') && !keep(name)) delete channels[id][name]
    tidy(channels, id)
  }
}

export const repoLabel = name => name === '*' ? 'all repos' : name === forks ? 'all forks' : `\`${name}\``
const kindNames = list => list.length === allKinds.length ? 'Everything' : list.map(kind => kinds[kind]).join(', ') || 'Nothing'
export const describeChannels = channels => Object.entries(channels).map(([id, repos]) => `- <#${id}>: ${Object.entries(repos).map(([name, list]) => `${kindNames(list)} from ${repoLabel(name)}`).join(' · ')}`)

export function cleanChannels(value, checkChannel, checkRepo) {
  const isMap = item => item !== null && typeof item === 'object' && !Array.isArray(item)
  if (!isMap(value)) throw new Error('channels should be an object')
  return Object.fromEntries(Object.entries(value).map(([id, repos]) => {
    checkChannel(id)
    if (!isMap(repos)) throw new Error(`channels.${id} should be an object`)
    return [id, Object.fromEntries(Object.entries(repos).map(([name, list]) => {
      if (!Array.isArray(list) || list.some(kind => !allKinds.includes(kind))) throw new Error(`channels.${id}.${name} has a kind of update the bot doesn't know`)
      return [name.startsWith('*') ? name : checkRepo(name), allKinds.filter(kind => list.includes(kind))]
    }).filter(([name]) => name && (!name.startsWith('*') || ['*', forks].includes(name))))]
  }).filter(([, repos]) => Object.keys(repos).length))
}

export function cleanBranches(value, checkRepo) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('branches should be an object')
  return Object.fromEntries(Object.entries(value).map(([name, list]) => {
    if (!Array.isArray(list) || list.some(branch => typeof branch !== 'string')) throw new Error(`branches.${name} should be a list of branch names`)
    return [name === '*' ? name : checkRepo(name), [...new Set(list.map(branch => branch.trim()).filter(Boolean))]]
  }).filter(([name, list]) => name && (list.length || value['*']?.length)))
}

export function fromRoutes({ repos, channels, routes = {}, commitChannels = {}, officialRepos = [], noCommentGuilds = [] }, guildOf) {
  const official = name => officialRepos.some(repo => same(repo, name))
  const routeOf = (kind, name, fork) => kind !== 'pulls' || routes.pulls ? kind : official(name) ? 'officialPulls' : fork ? 'unofficialPulls' : ''
  const gets = (id, kind, name, fork) => {
    const routed = [...(routes[routeOf(kind, name, fork)] ?? [])]
    if (kind === 'commits') routed.push(own(commitChannels, name) ?? own(commitChannels, name.split('/')[0]))
    if (routed.includes(id)) return true
    const guild = guildOf(id)
    if (!channels.includes(id) || routed.some(other => other && guild && guildOf(other) === guild)) return false
    return kind !== 'comments' || !noCommentGuilds.includes(guild)
  }
  const listFor = (id, name, fork) => allKinds.filter(kind => gets(id, kind, name, fork))
  const names = [...new Set([...officialRepos, ...Object.keys(commitChannels)])]
  const samples = [
    ['*', '?/?', [false]],
    ...names.filter(name => !name.includes('/')).map(name => [name, `${name}/?`, [false]]),
    [forks, `${repos[0]?.split('/')[0] ?? '?'}/?`, [true]],
    ...names.filter(name => name.includes('/')).map(name => [name, name, official(name) ? [false] : [false, true]])
  ]
  const result = {}
  for (const id of new Set([...channels, ...Object.values(routes).flat(), ...Object.values(commitChannels)].filter(Boolean))) {
    const entry = {}
    for (const [key, name, cases] of samples) {
      if (cases.some(fork => listFor(id, name, fork).join() !== kindsFor(entry, name, fork).join())) entry[key] = allKinds.filter(kind => cases.some(fork => gets(id, kind, name, fork)))
    }
    if (Object.values(entry).some(list => list.length)) result[id] = entry
  }
  return result
}
