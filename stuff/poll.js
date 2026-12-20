import { config, repos, excludedRepos, tracked, store, save } from './config.js'
import { ctx } from './ctx.js'
import { gh, tryGh, graphql, limitedUntil } from './github.js'
import { images, quote, by, commitLine, pickedBy, reviewNote, changes, prFacts, assets } from './format.js'
import { post, update, notify, buildCard, isOfficial } from './messages.js'
import { openThread, postInThread, closeThread, syncTags } from './forums.js'
import { activeFeeds, failing, feedToken } from './feeds.js'
import { hiddenUser, hiddenLabels, skippedCommit } from './filters.js'
import { mentioned, discordIdsFor } from './app.js'
import { digests } from './digest.js'
import { branchesFor } from './routes.js'
import { withDiff, smallChange } from './diff.js'

const hour = 60 * 60 * 1000
const day = 24 * hour
const green = 0x238636
const red = 0xda3633
const purple = 0x8957e5
const gray = 0x6e7681
const yellow = 0xe3b341
const pink = 0xdb61a2
const started = new Set()
const prints = new Map()
const checked = new Map()
export const seen = new Map()
export let homeRepos = []
const hot = new Map()
const woken = new Set()
let timer = null
let soon = false
let running = false
let again = false
const shape = `refs(refPrefix: "refs/heads/", first: 100) { nodes { name target { oid } } }
  tags: refs(refPrefix: "refs/tags/", first: 1, orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) { totalCount nodes { name } }
  pullRequests(first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { updatedAt } }
  issues(first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { updatedAt } }
  releases(first: 1, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { updatedAt publishedAt } }
  stargazerCount
  forkCount`

const api = path => gh(path, ctx.token)
const optional = path => tryGh(path, ctx.token)
const hiddenItem = item => !item || hiddenUser(item.user) || hiddenLabels(item.labels ?? [])
const others = (logins, self) => logins.filter(login => login && login.toLowerCase() !== self?.toLowerCase())

function prForum() {
  if (ctx.feed) return 'Pull requests'
  if (isOfficial(ctx.repo)) return 'Engine PR'
  if (ctx.repoInfo.fork) return 'Library-Fork PR'
}

async function prBase(pr) {
  const full = await optional(`/repos/${ctx.repo}/pulls/${pr.number}`) ?? pr
  const status = pr.merged_at ? ' · Merged' : pr.state === 'closed' ? ' · Closed' : ''
  const files = smallChange(full.changed_files, full.additions + full.deletions) ? await optional(`/repos/${ctx.repo}/pulls/${pr.number}/files`) : null
  return withDiff({
    color: pr.merged_at ? purple : pr.state === 'closed' ? red : green,
    avatar: pr.user.avatar_url,
    link: pr.html_url,
    images: images(pr.body),
    header: `*${pr.user.login} opened a pull request*\n## \`${ctx.repoName}/${pr.base.ref}\`\n**[Pull request #${pr.number}](${pr.html_url})**${status}`,
    blocks: [`**[${pr.title}](${pr.html_url})**${quote(pr.body)}\n${prFacts(full)}\n-# *${by(pr.user, 'opened', pr.created_at)}*`]
  }, ctx.repoInfo, `#${pr.number}`, files ?? [], ctx.feed ?? config)
}

async function postReview(number, reviewId, reviewComments, items) {
  if (ctx.state.reviews.includes(reviewId)) return
  const review = await optional(`/repos/${ctx.repo}/pulls/${number}/reviews/${reviewId}`)
  ctx.state.reviews.push(reviewId)
  const comments = reviewComments.filter(c => c.pull_request_review_id === reviewId).reverse()
  const quiet = review?.state === 'COMMENTED' && !review.body
  const pr = items[number]
  if (!review || (quiet && !comments.length) || hiddenUser(review.user) || hiddenLabels(pr?.labels ?? [])) return

  const verb = quiet ? 'commented' : { APPROVED: 'approved', CHANGES_REQUESTED: 'requested changes' }[review.state] ?? 'reviewed'
  const info = {
    user: review.user,
    action: verb,
    title: quiet ? `New review comment${comments.length === 1 ? '' : 's'} on pull request #${number}: ${pr?.title ?? ''}` : `Pull request #${number} ${verb}: ${pr?.title ?? ''}`,
    url: review.html_url,
    body: review.body,
    notes: [...comments.slice(0, 5).map(reviewNote), ...(comments.length > 5 ? [`-# and ${comments.length - 5} more comment(s)`] : [])],
    footer: by(review.user, verb, review.submitted_at),
    color: review.state === 'APPROVED' ? green : review.state === 'CHANGES_REQUESTED' ? red : null
  }
  const logins = others([pr?.user.login, ...mentioned(review.body), ...comments.flatMap(c => mentioned(c.body))], review.user.login)
  await notify({ ...info, kind: quiet ? 'comments' : 'pulls', mention: { logins } })
  await postInThread(`pr-${number}`, buildCard(info))
}

function openPrThread(key, pr) {
  return openThread(key, prForum(), `PR #${pr.number} ${pr.title}`, buildCard({
    user: pr.user,
    action: 'opened a pull request',
    heading: `${ctx.repoName}/${pr.base.ref}`,
    title: `[PR #${pr.number}]: ${pr.title}`,
    url: pr.html_url,
    body: pr.body,
    footer: by(pr.user, 'opened', pr.created_at),
    color: green
  }), pr.labels.map(label => label.name))
}

function prThreadChange(pr, prState) {
  if (prState === 'open') return
  const merged = prState === 'merged'
  const payload = buildCard({
    heading: `${ctx.repoName}/${pr.base.ref}`,
    title: `[Pull request #${pr.number} ${prState}]`,
    url: pr.html_url,
    color: merged ? purple : red
  })
  return closeThread(`pr-${pr.number}`, payload, merged ? 'Accepted/Merged' : 'Rejected')
}

function issueThreadChange(issue) {
  if (issue.state === 'open') return
  const reason = (issue.state_reason ?? 'completed').replace('_', ' ')
  const payload = buildCard({
    title: `Issue #${issue.number} closed as ${reason}`,
    url: issue.html_url,
    color: issue.state_reason === 'not_planned' ? gray : purple
  })
  return closeThread(`issue-${issue.number}`, payload, 'Closed')
}

export const ownedRepos = async (owner, token) => (await gh(`/users/${owner}/repos?per_page=100`, token)).map(repo => repo.full_name)

export async function watched() {
  const names = []
  for (const entry of repos) {
    if (entry.includes('/')) {
      names.push(entry)
      continue
    }
    try {
      names.push(...await ownedRepos(entry))
    } catch (err) {
      if (Date.now() < ctx.rateLimitedUntil) throw err
      console.log(`listing repos failed for ${entry}: ${err.message}`)
    }
  }
  const excluded = excludedRepos.map(name => name.toLowerCase())
  return names.filter(name => !excluded.includes(name.toLowerCase()))
}

async function fingerprints(names) {
  if (!names.length) return []
  const query = names.map((name, i) => {
    const [owner, repo] = name.split('/')
    return `r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) { ${shape} }`
  })
  const data = await graphql(`{\n${query.join('\n')}\n}`, ctx.token).catch(() => null)
  return names.map((_, i) => data ? JSON.stringify(data[`r${i}`] ?? null) : null)
}

const waiting = state => Object.values(state?.messages ?? {}).some(entry => !entry.finished && Date.now() - entry.createdAt < hour)

async function pollRepos(names, feed, awake) {
  ctx.feed = feed
  ctx.token = null
  ctx.states = feed ? (store.servers[feed.guild] ??= {}) : store.repos
  ctx.firstPoll = !started.has(feed?.guild ?? '')
  const keyOf = name => `${feed?.guild ?? ''} ${name}`
  const fail = (name, err) => {
    if (failing.get(keyOf(name)) !== err.message) console.log(`poll failed for ${name}: ${err.message}`)
    failing.set(keyOf(name), err.message)
  }
  if (feed) {
    try {
      ctx.token = await feedToken(feed)
    } catch (err) {
      for (const name of names) fail(name, err)
      return
    }
  }
  const found = await fingerprints(names)
  const lastCheck = name => checked.get(keyOf(name)) ?? 0
  const stale = names.filter(name => Date.now() - lastCheck(name) > 60000).sort((a, b) => lastCheck(a) - lastCheck(b)).slice(0, feed ? 1 : 2)
  for (const [i, name] of names.entries()) {
    const key = keyOf(name)
    if (found[i] === null || found[i] !== prints.get(key) || awake.has(name.toLowerCase())) hot.set(key, 3)
    else seen.set(key, Date.now())
    const rounds = hot.get(key) ?? 0
    if (rounds) hot.set(key, rounds - 1)
    if (!ctx.backfilling && !rounds && !stale.includes(name) && !waiting(ctx.states[name])) continue
    try {
      ctx.repoInfo = await api(`/repos/${name}`)
      ctx.repo = ctx.repoInfo.full_name
      ctx.repoName = ctx.repoInfo.name
      ctx.repoUrl = ctx.repoInfo.html_url
      ctx.state = ctx.states[ctx.repo]
      await pollRepo()
      prints.set(key, found[i])
      checked.set(key, Date.now())
      seen.set(key, Date.now())
      failing.delete(key)
    } catch (err) {
      if (Date.now() < limitedUntil(ctx.token)) throw err
      fail(name, err)
    }
  }
  started.add(feed?.guild ?? '')
}

async function poll() {
  const awake = new Set(woken)
  woken.clear()
  let home = []
  if (Date.now() >= ctx.rateLimitedUntil) {
    ctx.backfilling = ctx.backfill
    ctx.backfill = false
    try {
      home = homeRepos = await watched()
      await pollRepos(home, null, awake)
    } catch (err) {
      console.log(`poll failed: ${err.message}`)
      if (ctx.backfilling) ctx.backfill = true
    }
    ctx.backfilling = false
  }
  for (const feed of activeFeeds()) {
    ctx.backfilling = ctx.backfills.delete(feed.guild)
    try {
      await pollRepos(feed.repos, feed, awake)
    } catch (err) {
      console.log(`poll failed for server ${feed.guild}: ${err.message}`)
      if (ctx.backfilling) ctx.backfills.add(feed.guild)
    }
    ctx.backfilling = false
  }
  ctx.feed = null
  ctx.token = null
  save()
  await digests(home).catch(err => console.log(`digest failed: ${err.message}`))
}

async function pollRepo() {
  const { repo, repoName, repoUrl, repoInfo } = ctx
  let state = ctx.state

  const [branches, tags, pullList, issueList, comments, reviewComments, releases, runList, eventList] = await Promise.all([
    api(`/repos/${repo}/branches?per_page=100`),
    api(`/repos/${repo}/tags?per_page=100`),
    optional(`/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=100`),
    optional(`/repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=100`),
    optional(`/repos/${repo}/issues/comments?sort=created&direction=desc&per_page=100`),
    optional(`/repos/${repo}/pulls/comments?sort=created&direction=desc&per_page=100`),
    api(`/repos/${repo}/releases?per_page=20`),
    optional(`/repos/${repo}/actions/runs?per_page=50`),
    optional(`/repos/${repo}/events?per_page=100`)
  ])
  const pulls = pullList ?? []
  const allIssues = issueList ?? []
  const runs = runList?.workflow_runs
  const events = eventList ?? []
  const lastCommentId = comments && Math.max(0, ...comments.map(c => c.id))
  const doneRuns = runs?.filter(run => run.status === 'completed').map(run => `${run.id}-${run.run_attempt}`)
  const reviewersOf = pr => (pr.requested_reviewers ?? []).map(user => user.login)
  const openReviewers = () => Object.fromEntries(pulls.filter(pr => pr.state === 'open').map(pr => [pr.number, reviewersOf(pr)]))

  const heads = Object.fromEntries(branches.map(b => [b.name, b.commit.sha]))
  const picked = branchesFor((ctx.feed ?? config).branches, repo)
  const wanted = name => !picked.length || picked.some(branch => branch.toLowerCase() === name.toLowerCase())
  const tagShas = Object.fromEntries(tags.map(t => [t.name, t.commit.sha]))
  const issues = allIssues.filter(issue => !issue.pull_request)
  const items = Object.fromEntries([...allIssues, ...pulls].map(item => [item.number, item]))
  const builds = ctx.feed ? ctx.feed.builds : tracked.map(({ name }) => name)
  const since = new Date(state?.since)

  if (!state) {
    state = ctx.state = ctx.states[repo] = {
      since: new Date().toISOString(),
      branches: heads,
      tags: tagShas,
      prs: Object.fromEntries(pulls.map(pr => [pr.number, pr.merged_at ? 'merged' : pr.state])),
      issues: Object.fromEntries(issues.map(issue => [issue.number, issue.state])),
      lastCommentId,
      reviewComments: reviewComments?.map(c => c.id),
      reviews: [],
      reviewers: openReviewers(),
      lastReleaseId: Math.max(0, ...releases.map(r => r.id)),
      runs: doneRuns,
      events: events.map(e => e.id),
      messages: {},
      threads: {}
    }
    save()
    console.log(`initialised ${repo}, watching ${Object.keys(heads).length} branch(es)`)
    return
  }

  state.threads ??= {}
  state.reviewComments ??= reviewComments?.filter(c => c.id <= (state.lastReviewCommentId ?? Infinity)).map(c => c.id)
  state.reviews ??= []
  state.reviewers ??= openReviewers()
  state.lastCommentId ??= lastCommentId
  state.runs ??= doneRuns
  delete state.lastReviewCommentId
  const closing = []
  const wasEmpty = !Object.keys(state.branches).length

  for (const [kind, now, before, path] of [['Branch', heads, state.branches, 'tree'], ['Tag', tagShas, state.tags, 'releases/tag']]) {
    const shown = name => kind === 'Tag' || wanted(name)
    for (const name of Object.keys(now)) {
      if (name in before) continue
      if (shown(name)) await notify({ heading: `${repoName}/${name}`, title: `${kind} created`, url: `${repoUrl}/${path}/${name}`, color: green, kind: 'branches' })
      before[name] = null
    }
    for (const name of Object.keys(before)) {
      if (name in now) continue
      if (shown(name)) await notify({ heading: `${repoName}/${name}`, title: `${kind} deleted`, url: `${repoUrl}/${kind === 'Tag' ? 'tags' : 'branches'}`, color: red, kind: 'branches' })
      delete before[name]
    }
  }
  state.tags = tagShas
  save()

  for (const [name, sha] of Object.entries(heads)) {
    const old = state.branches[name]
    if (old === sha || !wanted(name)) continue

    let commits = []
    let count = 0
    let url
    let files
    let spec = sha.slice(0, 12)
    let forced = false
    try {
      const compare = await api(`/repos/${repo}/compare/${old ?? repoInfo.default_branch}...${sha}`)
      commits = compare.commits
      count = compare.total_commits
      url = compare.html_url
      files = compare.files
      const from = old ?? compare.base_commit?.sha
      if (from) spec = `${from.slice(0, 12)}...${spec}`
      forced = !!old && (compare.status === 'diverged' || compare.status === 'behind')
    } catch (err) {
      if (Date.now() < limitedUntil(ctx.token)) throw err
      if (old && err.message.includes(' 404 ')) forced = true
    }

    if (forced) {
      const head = await api(`/repos/${repo}/commits/${sha}`)
      const push = events.find(e => e.type === 'PushEvent' && e.payload.head === sha)
      const user = push?.actor ?? head.author
      if (!hiddenUser(user)) await notify({
        user,
        action: 'force pushed',
        heading: `${repoName}/${name}`,
        emoji: '⚠️',
        title: `Force pushed ${old.slice(0, 7)} → ${sha.slice(0, 7)}`,
        url: head.html_url,
        body: head.commit.message,
        footer: user ? by(user, 'force pushed', push?.created_at ?? head.commit.author.date) : head.commit.author.name,
        color: yellow,
        kind: 'commits'
      })
      state.branches[name] = sha
      save()
      continue
    }

    if (!commits.length && old) {
      commits = [await api(`/repos/${repo}/commits/${sha}`)]
      count = 1
      url = commits[0].html_url
      files = commits[0].files
      spec = sha.slice(0, 12)
    } else if (!commits.length && wasEmpty && name === repoInfo.default_branch) {
      commits = [...await api(`/repos/${repo}/commits?sha=${sha}&per_page=100`)].reverse()
      count = commits.length
      url = `${repoUrl}/commits/${name}`
    }
    const shown = commits.filter(commit => !skippedCommit(commit))
    count -= commits.length - shown.length
    if (!shown.length) {
      state.branches[name] = sha
      save()
      continue
    }

    const latest = shown[shown.length - 1]
    const merged = pulls.filter(pr => pr.merged_at && pr.base.ref === name && shown.some(commit => commit.sha === pr.merge_commit_sha))
    const picks = merged.length ? 0 : shown.filter(pickedBy).length
    const merger = merged.length ? (await optional(`/repos/${repo}/pulls/${merged[0].number}`))?.merged_by : null
    const pusher = merger ?? events.find(e => e.type === 'PushEvent' && e.payload.head === sha)?.actor ?? (pickedBy(latest) ? latest.committer : latest.author)
    const commitCount = `[${count} ${picks === shown.length ? 'cherry-picked' : 'new'} commit${count === 1 ? '' : 's'}](${url})`
    const header = merged.length
      ? [...merged.slice(0, 5).map(pr => `**[Merged #${pr.number} ${pr.title.slice(0, 100)}](${pr.html_url})**`), commitCount].join('\n')
      : `**${commitCount}**${picks && picks < shown.length ? ` · ${picks} cherry-picked` : ''}`
    const action = merged.length ? `merged ${merged.length === 1 ? 'a pull request' : `${merged.length} pull requests`}` : picks === shown.length ? 'cherry-picked' : 'pushed'
    const base = {
      color: merged.length ? purple : picks === shown.length ? pink : undefined,
      avatar: pusher?.avatar_url ?? repoInfo.owner.avatar_url,
      link: latest.html_url,
      header: `*${pusher?.login ?? (pickedBy(latest) || latest.commit.author.name)} ${action}*\n## \`${repoName}/${name}\`\n${header}${changes(files)}`,
      blocks: shown.slice(-5).map(commit => commitLine(commit, !merged.length))
    }
    await post(`push-${name}-${sha}`, 'commits', sha, files?.length && shown.length === commits.length ? withDiff(base, repoInfo, spec, files, ctx.feed ?? config) : base)
    state.branches[name] = sha
    save()
  }
  state.branches = heads

  for (const pr of [...pulls].reverse()) {
    const key = `pr-${pr.number}`
    const prState = pr.merged_at ? 'merged' : pr.state
    const was = state.prs[pr.number]
    const entry = state.messages[key]
    const hide = hiddenItem(pr)

    if (ctx.backfilling && prState === 'open' && !state.threads[key] && !hide) await openPrThread(key, pr)
    await syncTags(key, pr.labels.map(label => label.name))

    if (was === prState) {
      if (entry && entry.sha !== pr.head.sha) {
        entry.sha = pr.head.sha
        entry.base = await prBase(pr)
        entry.createdAt = Date.now()
        await update(key)
      }
      continue
    }

    if (was === undefined) {
      if (new Date(pr.created_at) >= since && !hide) {
        await post(key, 'pulls', pr.head.sha, await prBase(pr), prState, { logins: others(mentioned(pr.body), pr.user.login) })
        await openPrThread(key, pr)
      }
    } else if (entry) {
      entry.base = await prBase(pr)
      entry.prState = prState
      entry.sha = pr.head.sha
      await update(key)
    } else if (!hide) {
      await notify({
        heading: `${repoName}/${pr.base.ref}`,
        title: `Pull request #${pr.number} ${prState === 'open' ? 'reopened' : prState}: ${pr.title}`,
        url: pr.html_url,
        color: prState === 'merged' ? purple : prState === 'closed' ? red : green,
        kind: 'pulls'
      })
    }
    closing.push(() => prThreadChange(pr, prState))
    state.prs[pr.number] = prState
    save()
  }

  for (const pr of pulls.filter(pr => pr.state === 'open')) {
    const now = reviewersOf(pr)
    const added = now.filter(login => !(state.reviewers[pr.number] ?? []).includes(login))
    state.reviewers[pr.number] = now
    if (!added.length || !discordIdsFor(added).length || hiddenItem(pr)) continue
    await notify({
      user: pr.user,
      action: 'asked for a review',
      heading: `${repoName}/${pr.base.ref}`,
      title: `Review requested on pull request #${pr.number}: ${pr.title}`,
      url: pr.html_url,
      footer: `Waiting on ${added.join(', ')}`,
      color: yellow,
      kind: 'pulls',
      mention: { logins: added }
    })
  }
  for (const number of Object.keys(state.reviewers)) if (state.prs[number] !== 'open') delete state.reviewers[number]
  save()

  for (const issue of [...issues].reverse()) {
    const was = state.issues[issue.number]
    const hide = hiddenItem(issue)
    await syncTags(`issue-${issue.number}`, issue.labels.map(label => label.name))
    if (was === issue.state) continue
    if (was === undefined && new Date(issue.created_at) >= since && !hide) {
      const opened = {
        user: issue.user,
        action: 'opened an issue',
        title: `Issue #${issue.number} opened: ${issue.title}`,
        url: issue.html_url,
        body: issue.body,
        footer: by(issue.user, 'opened', issue.created_at),
        color: green
      }
      await notify({ ...opened, kind: 'issues', mention: { logins: others(mentioned(issue.body), issue.user.login) } })
      await openThread(`issue-${issue.number}`, 'Issues', `Issue #${issue.number} ${issue.title}`, buildCard(opened), issue.labels.map(label => label.name))
    } else if (was !== undefined && !hide) {
      const verb = issue.state === 'closed' ? 'closed' : 'reopened'
      await notify({
        title: `Issue #${issue.number} ${verb}: ${issue.title}`,
        url: issue.html_url,
        color: issue.state === 'open' ? green : issue.state_reason === 'not_planned' ? gray : purple,
        kind: 'issues'
      })
    }
    closing.push(() => issueThreadChange(issue))
    state.issues[issue.number] = issue.state
    save()
  }

  for (const comment of (comments ?? []).filter(c => c.id > state.lastCommentId).reverse()) {
    const number = comment.issue_url.split('/').pop()
    const kind = comment.html_url.includes('/pull/') ? 'pull request' : 'issue'
    const info = {
      user: comment.user,
      action: 'commented',
      title: `New comment on ${kind} #${number}: ${items[number]?.title ?? ''}`,
      url: comment.html_url,
      body: comment.body,
      footer: by(comment.user, 'commented', comment.created_at)
    }
    if (!hiddenUser(comment.user) && !hiddenLabels(items[number]?.labels ?? [])) {
      await notify({ ...info, kind: 'comments', mention: { logins: others(mentioned(comment.body), comment.user.login) } })
      await postInThread(`${kind === 'issue' ? 'issue' : 'pr'}-${number}`, buildCard(info))
    }
    state.lastCommentId = comment.id
    save()
  }

  for (const comment of (reviewComments ?? []).filter(c => !state.reviewComments.includes(c.id)).reverse()) {
    await postReview(comment.pull_request_url.split('/').pop(), comment.pull_request_review_id, reviewComments, items)
    state.reviewComments.push(comment.id)
    save()
  }
  state.reviewComments = state.reviewComments?.slice(-500)

  for (const release of releases.filter(r => r.id > state.lastReleaseId && !r.draft).reverse()) {
    await notify({
      user: release.author,
      action: 'published a release',
      title: `${release.prerelease ? 'Pre-release' : 'Release'} published: ${release.name || release.tag_name}`,
      url: release.html_url,
      body: release.body,
      notes: assets(release),
      footer: by(release.author, 'published', release.published_at),
      color: green,
      kind: 'releases',
      mention: { release: true }
    })
    state.lastReleaseId = release.id
    save()
  }

  for (const run of [...runs ?? []].reverse()) {
    const key = `${run.id}-${run.run_attempt}`
    if (run.status !== 'completed' || builds.includes(run.name) || state.runs.includes(key)) continue
    const success = run.conclusion === 'success'
    if (!hiddenUser(run.actor)) await notify({
      user: run.actor,
      action: 'triggered a workflow',
      heading: `${repoName}/${run.head_branch}`,
      emoji: success ? '✅' : '❌',
      title: `${run.name} #${run.run_number} ${run.conclusion}`,
      url: run.html_url,
      footer: by(run.actor, `triggered it by ${run.event}`, run.run_started_at),
      color: success ? green : red,
      kind: 'actions'
    })
    state.runs.push(key)
    save()
  }
  state.runs = state.runs?.slice(-200)

  for (const event of [...events].reverse()) {
    if (state.events.includes(event.id)) continue
    const { actor, payload } = event
    let card
    if (new Date(event.created_at) < since || hiddenUser(actor)) card = null
    else if (event.type === 'PullRequestReviewEvent') {
      if (payload.action === 'created') await postReview(payload.pull_request.number, payload.review.id, reviewComments ?? [], items)
    } else if (event.type === 'CommitCommentEvent') {
      card = {
        action: 'commented',
        title: `New comment on commit ${payload.comment.commit_id.slice(0, 7)}`,
        url: payload.comment.html_url,
        body: payload.comment.body,
        footer: by(actor, 'commented', payload.comment.created_at),
        kind: 'comments',
        mention: { logins: others(mentioned(payload.comment.body), actor.login) }
      }
    } else if (event.type === 'WatchEvent') {
      card = { action: 'starred', title: 'New star', url: `${repoUrl}/stargazers`, footer: by(actor, 'starred the repo', event.created_at), color: yellow, kind: 'stars' }
    } else if (event.type === 'ForkEvent') {
      card = { action: 'forked', title: `New fork: ${payload.forkee.full_name}`, url: payload.forkee.html_url, footer: by(actor, 'forked the repo', event.created_at), kind: 'stars' }
    } else if (event.type === 'MemberEvent') {
      card = { action: `${payload.action} a collaborator`, title: `Collaborator ${payload.action}: ${payload.member.login}`, url: payload.member.html_url, footer: by(actor, payload.action, event.created_at) }
    } else if (event.type === 'GollumEvent') {
      card = { action: 'edited the wiki', title: `Wiki updated: ${payload.pages.map(page => page.title).join(', ')}`, url: payload.pages[0].html_url, footer: by(actor, 'edited the wiki', event.created_at) }
    } else if (event.type === 'PublicEvent') {
      card = { action: 'made the repo public', title: 'Repository made public', url: repoUrl, footer: by(actor, 'made it public', event.created_at) }
    }
    if (card) await notify({ user: actor, kind: 'other', ...card })
    state.events.push(event.id)
    save()
  }
  state.events = state.events.slice(-500)
  state.reviews = state.reviews.slice(-500)

  for (const close of closing) await close()

  for (const [key, entry] of Object.entries(state.messages)) {
    const old = Date.now() - entry.createdAt > day
    if ((!entry.finished || ctx.firstPoll) && !old) await update(key)
    if (old && entry.prState !== 'open') delete state.messages[key]
  }
  save()
}

export function wake(name) {
  woken.add(name.toLowerCase())
  if (running) again = true
  else if (timer && !soon) {
    clearTimeout(timer)
    soon = true
    timer = setTimeout(loop, 2000)
  }
}

export async function loop() {
  running = true
  soon = false
  again = false
  try {
    await poll()
  } catch (err) {
    console.log(`poll failed: ${err.message}`)
  }
  running = false
  soon = again
  timer = setTimeout(loop, again ? 2000 : (config.pollSeconds || 30) * 1000)
}
