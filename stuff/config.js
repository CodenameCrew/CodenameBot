import fs from 'fs'
import { load, persist, migrate } from './db.js'
import { fromRoutes } from './routes.js'

const envPath = new URL('../.env', import.meta.url)
if (fs.existsSync(envPath)) process.loadEnvFile(envPath)

const statePath = new URL('../state.json', import.meta.url)
const configPath = new URL('../config.json', import.meta.url)
const tmpConfigPath = new URL('../config.json.tmp', import.meta.url)
const backupPath = new URL('../config.old.json', import.meta.url)

export const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
config.channels ??= config.routes ? [] : {}
config.branches ??= {}
config.forums ??= {}
config.repos ??= []
config.excludedRepos ??= []
config.officialRepos ??= []
config.tracked ??= []
config.allowedRoles ??= []
config.admins ??= []
config.ignoreBots ??= false
config.ignoreUsers ??= []
config.skipWords ??= []
config.ignoreLabels ??= []
config.releasePing ??= ''
config.digest ??= { every: '', channel: '' }
config.previews ??= true
config.diffs ??= 'public'
config.support ??= { channel: '' }

export let repos = config.repos
export let excludedRepos = config.excludedRepos
export let tracked = config.tracked
export const dryRun = !!process.env.DRY_RUN
export const homeGuild = '1572256239092629517'
export const panelUrl = (process.env.PANEL_URL || 'https://bot.codename-engine.com').replace(/\/+$/, '')
export const invitePermissions = '292058131456'
export const inviteUrl = clientId => `https://discord.com/oauth2/authorize?client_id=${clientId}&scope=bot+applications.commands&permissions=${invitePermissions}`
export let allowedRoles = config.allowedRoles

// the panel swaps in new arrays, so the shortcuts above have to follow
export function applyConfig(next) {
  Object.assign(config, next)
  repos = config.repos
  excludedRepos = config.excludedRepos
  tracked = config.tracked
  allowedRoles = config.allowedRoles
}

migrate(statePath, old => {
  const { repos = config.repo ? { [config.repo]: old } : {}, servers = {}, ...misc } = old.repos ? old : {}
  persist('repos', repos)
  persist('servers', servers)
  persist('misc', misc)
})
export const store = { ...load('misc'), repos: load('repos'), servers: load('servers') }

export function save() {
  const { repos, servers, ...misc } = store
  persist('repos', repos)
  persist('servers', servers)
  persist('misc', misc)
}

export function saveConfig(data = config) {
  fs.writeFileSync(tmpConfigPath, JSON.stringify(data, null, 2))
  fs.renameSync(tmpConfigPath, configPath)
}

export const oldConfig = () => Array.isArray(config.channels)
export const allChannels = () => oldConfig() ? [] : Object.keys(config.channels)

export function upgradeConfig(guildOf) {
  if (!oldConfig()) return
  fs.copyFileSync(configPath, backupPath)
  for (const state of Object.values(store.repos)) for (const entry of Object.values(state.messages ?? {})) entry.messageIds ??= { [config.channels[0]]: entry.messageId }
  const channels = fromRoutes(config, guildOf)
  if (config.branch) config.branches['*'] = [config.branch]
  for (const key of ['routes', 'commitChannels', 'noCommentGuilds', 'branch']) delete config[key]
  config.channels = channels
  saveConfig()
  save()
  console.log('moved the routes in config.json to the new channels setting, the old file is now config.old.json')
}
