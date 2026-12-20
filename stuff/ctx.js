export const ctx = {
  repo: null,
  repoName: null,
  repoUrl: null,
  repoInfo: null,
  state: null,
  states: null,
  feed: null,
  token: null,
  client: null,
  rateLimitedUntil: 0,
  firstPoll: true,
  backfill: false,
  backfills: new Set(),
  backfilling: false
}
