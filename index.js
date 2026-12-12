import { Client, GatewayIntentBits, Events } from 'discord.js'
import { repos, excludedRepos, allChannels, dryRun } from './stuff/config.js'
import { ctx } from './stuff/ctx.js'
import { loop } from './stuff/poll.js'
import { setupBugSync } from './stuff/bugsync.js'
import { settingsCommands } from './stuff/settings.js'
import { feedCommand, setupCommand, systemInfoCommand, inviteCommand, handleCommand } from './stuff/commands.js'
import { startPanel } from './stuff/panel.js'
import { licenseCommand, startLicenses } from './stuff/licenses.js'

console.log(process.env.GITHUB_TOKEN ? 'github token loaded' : 'no github token, requests are anonymous')
console.log(repos.length ? `watching ${repos.join(', ')}` : 'no repos in config.json, nothing to watch')
if (excludedRepos.length) console.log(`excluding ${excludedRepos.join(', ')}`)

startPanel()

if (dryRun) {
  loop()
} else {
  const client = ctx.client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    sweepers: { threads: { interval: 0, lifetime: 0 } }
  })

  setupBugSync(client)

  client.on(Events.InteractionCreate, handleCommand)

  client.once(Events.ClientReady, async () => {
    startLicenses(client)
    try {
      const set = await client.application.commands.set([feedCommand, setupCommand, systemInfoCommand, inviteCommand, licenseCommand, ...settingsCommands])
      console.log(`registered ${set.size} slash commands: ${set.map(command => command.name).join(', ')}`)
    } catch (err) {
      console.log(`registering slash commands failed: ${err.message}`)
      console.log(JSON.stringify(err.rawError ?? err.requestBody ?? {}, null, 2))
    }
    console.log(`logged in as ${client.user.tag}, posting in ${allChannels().length} channel(s)`)
    loop()
  })

  await client.login(process.env.DISCORD_TOKEN)
}
