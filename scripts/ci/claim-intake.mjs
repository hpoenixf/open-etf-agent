import { readFile, appendFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export const marker = 'claim: review'
const githubLogin = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const accepted = new Set(['good first issue', 'ai-friendly'])
const excluded = new Set(['security', 'do not claim', 'blocked', 'wontfix', 'duplicate', 'invalid'])

export function parseClaim(event) {
  if (event?.action !== 'created' || !event.issue || event.issue.pull_request) return null
  const { comment, sender } = event
  const author = comment?.user?.login
  if (comment?.body !== '/claim' || comment?.user?.type !== 'User' ||
      sender?.type !== 'User' || sender.login !== author ||
      typeof author !== 'string' || !githubLogin.test(author) ||
      !Number.isSafeInteger(comment.id) || comment.id < 1 ||
      !Number.isSafeInteger(event.issue.number) || event.issue.number < 1) return null
  return { author, issue: event.issue.number, comment: comment.id }
}

export function reviewReason(issue, assignedIssues, author) {
  if (issue.state !== 'open' || issue.pull_request || issue.locked) return 'not-open-issue'
  const labels = new Set(issue.labels.map(x => x.name.toLowerCase()))
  if ([...labels].some(x => excluded.has(x)) || ![...labels].some(x => accepted.has(x))) return 'not-intake-eligible'
  if (issue.assignees.length > 0) return 'already-assigned'
  if (assignedIssues.some(x => !x.pull_request && x.state === 'open' &&
      x.assignees.some(a => a.login.toLowerCase() === author.toLowerCase()))) return 'existing-assignment-review'
  if (labels.has(marker)) return 'already-marked'
  return null
}

const autoLabel = 'claim:auto'
const priorityLabel = 'first-time-priority'
const buildHeader = '**Build / 实际功能**'
const buildClaim = '> **Claiming / 认领**: Open to everyone from publication.'
const sameLogin = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase()
const replyTag = (claim) => `<!-- fundlix-claim-approved:${claim.comment} -->`
const supportsAuto = issue => {
  if (typeof issue.body !== 'string') return false
  const lines = issue.body.trimStart().split(/\r?\n/)
  const names = new Set(issue.labels.map(l => l.name.toLowerCase()))
  if (names.has('good first issue') && names.has(priorityLabel)) return 'first-time'
  const claimLine = lines.slice(1).find(line => line.trim() !== '')
  const maintainerFormat = lines[0] === buildHeader &&
    (claimLine === buildClaim ||
      claimLine === buildClaim + ' Comment before working and wait for a maintainer to confirm; one active claim per person.')
  const publishedClaim = lines.slice(1, 10).findIndex(line => line.trim() === '### Claiming / 认领')
  const currentFormat = lines[0] === '**Task type / 任务类型:** Build / 实际功能' &&
    publishedClaim >= 0 && lines[publishedClaim + 2]?.startsWith('Open to everyone from the start. / 发布即面向所有贡献者。')
  return (maintainerFormat || currentFormat) &&
    !/first-time|新人优先|48\s*小时/i.test(lines.slice(0, 9).join('\n')) &&
    names.has('good first issue') && names.has(autoLabel) && !names.has(priorityLabel) ? 'build' : null
}

async function autoApprove({ api, issuePath, repo, claim, mode }) {
  const browse = path => api(path, { complete: true })
  const sole = comments => {
    if (!comments || comments.some(c => typeof c.body !== 'string')) return false
    const requests = comments.filter(c => c.body === '/claim' && c.user?.type === 'User')
    // Replies/requests with human coordination or prior grants require maintainers.
    return requests.length === 1 && comments.length === 1 &&
      requests[0].id === claim.comment && sameLogin(requests[0].user.login, claim.author)
  }
  const collision = (timeline, pulls) => {
    if (!timeline || !pulls) return true
    if (timeline.some(x => ['connected', 'cross-referenced', 'referenced'].includes(x.event))) return true
    const mention = new RegExp(`(?:#|/issues/|\\bFLX-)${claim.issue}(?![0-9])`, 'i')
    return pulls.some(pr => typeof pr.title !== 'string' || !pr.user?.login ||
      sameLogin(pr.user.login, claim.author) || mention.test(pr.title + ' ' + (pr.body ?? '')))
  }
  const read = async () => Promise.all([
    api(issuePath),
    browse(issuePath + '/comments?per_page=100'),
    browse(issuePath + '/timeline?per_page=100'),
    browse(`/repos/${repo}/pulls?state=open&per_page=100`),
    browse(`/repos/${repo}/issues?state=open&assignee=${encodeURIComponent(claim.author)}&per_page=100`)
  ])
  // Search errors, partial results and prior merges must never approve a priority claim.
  const qualifyingNewcomer = async () => {
    if (mode !== 'first-time') return true
    const q = encodeURIComponent('repo:' + repo + ' is:pr is:merged author:' + claim.author)
    try {
      const result = await api('/search/issues?q=' + q + '&per_page=1')
      return result?.incomplete_results === false && result.total_count === 0 &&
        Array.isArray(result.items) && result.items.length === 0
    } catch {
      return false
    }
  }
  const eligible = (issue, comments, timeline, pulls, assigned, alreadyAssigned) => {
    if (supportsAuto(issue) !== mode || !sole(comments) || collision(timeline, pulls) || !assigned) return false
    const own = issue.assignees.length === 1 && sameLogin(issue.assignees[0].login, claim.author)
    const others = assigned.filter(x => !x.pull_request && x.number !== claim.issue)
    return others.length === 0 && (alreadyAssigned ? own : issue.assignees.length === 0) &&
      issue.state === 'open' && !issue.locked && !issue.pull_request &&
      !issue.labels.some(x => excluded.has(x.name.toLowerCase()))
  }
  if (!await qualifyingNewcomer() || !eligible(...await read(), false)) return 'auto-review'
  await api(issuePath + '/assignees', { method: 'POST', body: { assignees: [claim.author] } })
  if (!eligible(...await read(), true)) return 'assignment-needs-review'
  await api(issuePath + '/comments', {
    method: 'POST', body: { body: '可以开发。请按 Issue 的范围和验收要求提交 PR。\n\nYou can start. Please follow the issue scope and verification checklist.\n\n' + replyTag(claim) }
  })
  return 'approved'
}

export async function runIntake(event, { repo, api, note }) {
  const claim = parseClaim(event)
  if (!claim) return 'ignored'
  if (event.repository?.full_name !== repo || !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return 'invalid-repository'

  const issuePath = `/repos/${repo}/issues/${claim.issue}`
  const [issue, assigned] = await Promise.all([
    api(issuePath),
    api(`/repos/${repo}/issues?state=open&assignee=${encodeURIComponent(claim.author)}&per_page=100`)
  ])
  const reason = reviewReason(issue, assigned, claim.author)
  const line = `Claim request: [#${claim.issue} comment](https://github.com/${repo}/issues/${claim.issue}#issuecomment-${claim.comment}) by \`@${claim.author}\`.`
  if (reason) {
    await note(`${line} No change: \`${reason}\`. No assignment was made.`)
    return reason
  }

  const mode = supportsAuto(issue)
  if (mode) {
    const result = await autoApprove({ api, issuePath, repo, claim, mode })
    await note(`${line} ${result === 'approved' ? 'Assigned and replied.' : 'Automatic approval stopped; maintainer review required.'}`)
    if (result === 'approved' || result === 'assignment-needs-review') return result
  }
  const existing = await api(`/repos/${repo}/labels/${encodeURIComponent(marker)}`, { allowMissing: true })
  if (!existing) {
    await note(`${line} Awaiting maintainer review (summary only). Optional existing label \`${marker}\` was not found; no label was created.`)
    return 'summary-only'
  }
  await api(`${issuePath}/labels`, { method: 'POST', body: { labels: [marker] } })
  await note(`${line} Marked for maintainer review; this is not approval or assignment.`)
  return 'marked'
}

async function main() {
  const { GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_STEP_SUMMARY } = process.env
  const event = JSON.parse(await readFile(GITHUB_EVENT_PATH, 'utf8'))
  const api = async (path, { method = 'GET', body, allowMissing, complete } = {}) => {
    const response = await fetch('https://api.github.com' + path, {
      method, headers: {
        authorization: `Bearer ${GITHUB_TOKEN}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28'
      },
      redirect: 'error',
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000)
    })
    if (allowMissing && response.status === 404) return null
    if (!response.ok) throw new Error(`GitHub claim intake API returned HTTP ${response.status}`)
    if (complete && /rel="next"/.test(response.headers.get('link') ?? '')) return null
    const json = await response.json()
    return complete && !Array.isArray(json) ? null : json
  }
  await runIntake(event, {
    repo: GITHUB_REPOSITORY, api,
    note: text => appendFile(GITHUB_STEP_SUMMARY, text + '\n')
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
