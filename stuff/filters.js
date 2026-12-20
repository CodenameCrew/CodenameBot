import { config } from './config.js'
import { ctx } from './ctx.js'

const rules = () => ctx.feed ?? config
const has = (list, value) => list.some(item => item.toLowerCase() === (value ?? '').toLowerCase())

export const isBot = user => user?.type === 'Bot' || /\[bot\]$/i.test(user?.login ?? '')
export const hiddenUser = (user, from = rules()) => !!user && ((from.ignoreBots && isBot(user)) || has(from.ignoreUsers, user.login))
export const hiddenLabels = (labels, from = rules()) => labels.some(label => has(from.ignoreLabels, label.name ?? label))
export const skippedCommit = (commit, from = rules()) => hiddenUser(commit.author, from) || has(from.ignoreUsers, commit.commit.author?.name) || from.skipWords.some(word => commit.commit.message.toLowerCase().includes(word.toLowerCase()))
