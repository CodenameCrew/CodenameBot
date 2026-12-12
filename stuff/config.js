import fs from 'fs'

const envPath = new URL('../.env', import.meta.url)
if (fs.existsSync(envPath)) process.loadEnvFile(envPath)

const statePath = new URL('../state.json', import.meta.url)
const configPath = new URL('../config.json', import.meta.url)
const tmpConfigPath = new URL('../config.json.tmp', import.meta.url)

export const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
config.channels ??= []
config.routes ??= {}
config.commitChannels ??= {}
config.forums ??= {}
config.repos ??= []
config.excludedRepos ??= []
config.officialRepos ??= []
config.tracked ??= []
config.allowedRoles ??= []
config.noCommentGuilds ??= []

export let repos = config.repos
export let excludedRepos = config.excludedRepos
export let tracked = config.tracked
export const dryRun = !!process.env.DRY_RUN
export const panelUrl = (process.env.PANEL_URL || 'https://bot.codename-engine.com').replace(/\/+$/, '')
export const inviteUrl = clientId => `https://discord.com/oauth2/authorize?client_id=${clientId}&scope=bot+applications.commands&permissions=347136`
export let allowedRoles = config.allowedRoles
export let noCommentGuilds = config.noCommentGuilds

// the panel swaps in new arrays, so the shortcuts above have to follow
export function applyConfig(next) {
  Object.assign(config, next)
  repos = config.repos
  excludedRepos = config.excludedRepos
  tracked = config.tracked
  allowedRoles = config.allowedRoles
  noCommentGuilds = config.noCommentGuilds
}

const loaded = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : { repos: {} }
export const store = loaded.repos ? loaded : { repos: config.repo ? { [config.repo]: loaded } : {} }

export function save() {
  fs.writeFileSync(statePath, JSON.stringify(store, null, 2))
}

export function saveConfig(data = config) {
  fs.writeFileSync(tmpConfigPath, JSON.stringify(data, null, 2))
  fs.renameSync(tmpConfigPath, configPath)
}

export function commitChannel(repo) {
  const find = name => Object.entries(config.commitChannels).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1]
  return find(repo) ?? find(repo.split('/')[0])
}

export function allChannels() {
  return [...new Set([...Object.values(config.routes).flat(), ...Object.values(config.commitChannels), ...config.channels])]
}
