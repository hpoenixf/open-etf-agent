import { appendFile, readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { parseClaim, runIntake } from './claim-intake.mjs'

const repo = 'hpoenixf/fundlix'
const repoId = 1434437757
const apiRoot = '/repos/' + repo
const webRoot = 'https://github.com/' + repo
const closeProofQuery = 'query LatestFundlixClosure($number: Int!) {' +
  ' repository(owner: "hpoenixf", name: "fundlix") {' +
  ' nameWithOwner isPrivate issue(number: $number) {' +
  ' number state timelineItems(last: 1, itemTypes: [CLOSED_EVENT, REOPENED_EVENT]) {' +
  ' nodes { __typename ... on ClosedEvent {' +
  ' createdAt closer { __typename ... on PullRequest { id number repository { nameWithOwner } } }' +
  ' } } } } } }'
const maintainer = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])
const contributor = new Set(['NONE', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', 'CONTRIBUTOR'])
const claimReplies = new Set([
  'already-assigned', 'existing-assignment-review', 'already-marked',
  'assignment-needs-review', 'summary-only', 'marked'
])
const protectedIssue = new Set(['security', 'do not claim', 'invalid', 'duplicate', 'wontfix'])
const login = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/u.test(value) && !/\s/u.test(value)
const number = value => Number.isSafeInteger(value) && value > 0
const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
const bot = user => user?.type === 'Bot' && user.login === 'github-actions[bot]'
const human = item => item?.user?.type === 'User' && maintainer.has(item.author_association)
const external = (item, user = item?.user) => user?.type === 'User' && login(user.login) &&
  user.login.toLowerCase() !== 'hpoenixf' && contributor.has(item.author_association)
const matchRepo = value => value?.id === repoId && value.full_name === repo && value.private === false
const isPullBase = pr => pr?.base?.ref === 'main' && matchRepo(pr.base.repo)
const sameLogin = (a, b) => login(a) && login(b) && a.toLowerCase() === b.toLowerCase()
const issuePath = id => apiRoot + '/issues/' + id
const prPath = id => apiRoot + '/pulls/' + id
const commentPath = path => path + '/comments?per_page=100'
const claimMark = id => '<!-- fundlix-lifecycle:v1:claim:' + id + ' -->'
const prMark = (id, phase) => '<!-- fundlix-lifecycle:v1:pr:' + id + ':' + phase + ' -->'
const ownsMark = (comments, marker) =>
  Array.isArray(comments) && comments.some(c => (bot(c.user) || human(c)) &&
    typeof c.body === 'string' && c.body.split(/\r?\n/u).some(line => line.trim() === marker))
const commentedAfter = (comments, time) => instant(time) && Array.isArray(comments) &&
  comments.some(c => human(c) && instant(c.created_at) && Date.parse(c.created_at) >= Date.parse(time) &&
    typeof c.body === 'string' && c.body.trim() !== '')
const isPublicIssue = (issue, id) => issue?.number === id && !issue.pull_request &&
  issue.repository_url === 'https://api.github.com' + apiRoot && issue.locked === false &&
  Array.isArray(issue.labels) && !issue.labels.some(x => typeof x?.name !== 'string' ||
    protectedIssue.has(x.name.toLowerCase()))

async function postOnce(api, path, marker, body, alreadyHuman = () => false) {
  const comments = await api(commentPath(path), { complete: true })
  if (!Array.isArray(comments)) return 'unknown-comments'
  if (ownsMark(comments, marker) || alreadyHuman(comments)) return 'already-replied'
  try {
    const result = await api(path + '/comments', {
      method: 'POST', body: { body: body + '\n\n' + marker }
    })
    if (number(result?.id)) return 'replied'
  } catch {
    // Do not retry an uncertain write. Check if GitHub received it below.
  }
  const readback = await api(commentPath(path), { complete: true })
  if (ownsMark(readback, marker)) return 'reply-reconciled'
  throw new Error('GitHub contributor reply outcome unknown; no automatic retry')
}

function claimWithFreshFacts(result, claim, issue, comments) {
  const assigned = Array.isArray(issue.assignees) ? issue.assignees : []
  if (assigned.some(a => !sameLogin(a.login, claim.author)))
    return 'Thanks for offering to help! This issue already has an assignee. Please choose another unassigned issue, or wait for a maintainer to reopen this claim.'
  if (result === 'existing-assignment-review')
    return 'Thanks for the claim! Please finish your current claim, or ask a maintainer to release it, before starting another.'
  if (result === 'assignment-needs-review' || assigned.some(a => sameLogin(a.login, claim.author)))
    return 'Thanks for the claim! The assignment still needs a maintainer check. Please wait for confirmation before starting.'
  if (comments.some(c => c.id !== claim.comment && c.body === '/claim' &&
      external(c) && !sameLogin(c.user.login, claim.author)))
    return 'Thanks for offering to help! There are competing claims on this issue. Please wait for a maintainer to confirm who should start, so no work is duplicated.'
  return 'Thanks for the claim! It’s waiting for maintainer review. Please wait for confirmation before starting.'
}

async function replyToClaim(event, { api, note = () => {} }) {
  const claim = parseClaim(event)
  if (!claim || !external(event.comment)) return 'ignored'
  const path = issuePath(claim.issue)
  const mark = claimMark(claim.comment)
  const existingApproval = '<!-- fundlix-claim-approved:' + claim.comment + ' -->'
  const [issue, comments] = await Promise.all([
    api(path), api(commentPath(path), { complete: true })
  ])
  if (!isPublicIssue(issue, claim.issue) || issue.state !== 'open') return 'ignored'
  if (!Array.isArray(comments)) return 'unknown-comments'
  const original = comments.find(c => c.id === claim.comment)
  if (!original || original.body !== '/claim' || !external(original) ||
      !sameLogin(original.user.login, claim.author)) return 'ignored'
  const humanAnswered = list => commentedAfter(list, original.created_at)
  if (ownsMark(comments, mark) || ownsMark(comments, existingApproval) || humanAnswered(comments))
    return 'already-replied'

  // Keep all assignment decisions inside the existing, stricter starter bot.
  const result = await runIntake(event, { api, repo, note })
  if (!claimReplies.has(result)) return result
  const current = await api(path)
  if (!isPublicIssue(current, claim.issue) || current.state !== 'open' ||
      !Array.isArray(current.assignees)) return 'ignored'
  return postOnce(api, path, mark, claimWithFreshFacts(result, claim, current, comments),
    list => humanAnswered(list) || ownsMark(list, existingApproval))
}

// Recognize a top-level opt-in reference or our structured FLX title, not an
// arbitrary mention, quoted example, code block, or a cross-repository URL.
export function pullIssueRefs(pr) {
  const body = typeof pr?.body === 'string' ? pr.body : ''
  const refs = new Map()
  let fence
  for (const line of body.split(/\r?\n/u)) {
    const marker = /^ {0,3}(\x60{3,}|~{3,})/u.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined
      continue
    }
    if (fence) continue
    const found = /^ {0,3}(?:[-*] +)?(close[sd]?|fix(?:es|ed)?|resolve[sd]?|refs?|related(?: +to)?|partial(?:ly)?(?: +(?:for|addresses|implements|closes|fixes|resolves))?|part +of)\s+(#|hpoenixf\/fundlix#|https:\/\/github\.com\/hpoenixf\/fundlix\/issues\/)([1-9][0-9]{0,9})(?=$|[ \t.,;)](?![0-9]))/iu.exec(line)
    if (!found) continue
    const id = Number(found[3])
    if (!number(id)) continue
    const closing = /^(?:close|fix|resolve)/iu.test(found[1])
    // An explicit partial/reference qualifier wins over a closing directive.
    refs.set(id, (refs.get(id) ?? true) && closing)
  }
  const title = typeof pr?.title === 'string' ? pr.title : ''
  const hinted = /^FLX-([1-9][0-9]{0,9})\s*:/iu.exec(title)
  if (hinted && !refs.has(Number(hinted[1]))) refs.set(Number(hinted[1]), false)
  return refs.size <= 6 ? [...refs].map(([id, closes]) => ({ id, closes })) : []
}

async function associatedIssues(api, pr) {
  const refs = pullIssueRefs(pr)
  const issues = await Promise.all(refs.map(async link => {
    const issue = await api(issuePath(link.id), { allowMissing: true })
    return isPublicIssue(issue, link.id) ? { ...link, issue } : null
  }))
  return issues.filter(Boolean)
}

async function confirmsClosure(lookupClose, pr, link) {
  const issue = link.issue
  if (!link.closes || issue.state !== 'closed' || issue.state_reason !== 'completed' ||
      !instant(issue.closed_at) || Date.parse(issue.closed_at) < Date.parse(pr.merged_at) ||
      typeof pr.node_id !== 'string' || pr.node_id.length === 0) return false
  try {
    const result = await lookupClose(link.id)
    if (!result || (result.errors !== undefined &&
        (!Array.isArray(result.errors) || result.errors.length !== 0))) return false
    const repository = result.data?.repository
    const evidence = repository?.issue
    const nodes = evidence?.timelineItems?.nodes
    const newest = nodes?.[0]
    const closer = newest?.closer
    return repository?.nameWithOwner === repo && repository.isPrivate === false &&
      evidence?.number === link.id && evidence.state === 'CLOSED' &&
      Array.isArray(nodes) && nodes.length === 1 && newest?.__typename === 'ClosedEvent' &&
      instant(newest.createdAt) && Date.parse(newest.createdAt) === Date.parse(issue.closed_at) &&
      closer?.__typename === 'PullRequest' && closer.id === pr.node_id &&
      closer.number === pr.number && closer.repository?.nameWithOwner === repo
  } catch {
    // A missing or unavailable attribution is not proof that this PR caused the closure.
    return false
  }
}

function prBody(phase, pr, links, confirmed) {
  const issueLink = x => '[#' + x.id + '](' + webRoot + '/issues/' + x.id + ')'
  if (phase === 'received') {
    const checks = '[Checks](' + webRoot + '/pull/' + pr.number + '/checks)'
    const draft = pr.draft === true ? ' This is still a draft; mark it ready when you want review.' : ''
    return 'Thanks for opening this PR!' + draft + ' See ' + checks +
      ' for CI; fork checks may still be waiting for approval. If not already included, please add the test command, result, and any limits to the PR description.'
  }
  const followUp = links.filter(x => !confirmed.includes(x))
  return 'Merged. Thanks for contributing!' +
    (confirmed.length ? ' Closed issue' + (confirmed.length === 1 ? '' : 's') + ': ' + confirmed.map(issueLink).join(', ') + '.' : '') +
    (followUp.length ? ' Related follow-up: ' + followUp.map(issueLink).join(', ') + '.' : '')
}

async function replyToPull(event, { api, lookupClose = async () => null }) {
  const opening = event?.action === 'opened' || event?.action === 'ready_for_review'
  const closing = event?.action === 'closed' && event?.pull_request?.merged === true
  const payload = event?.pull_request
  if ((!opening && !closing) || !number(payload?.number) || !number(payload?.id) ||
      payload.number !== event.number || !isPullBase(payload) || !external(payload)) return 'ignored'
  const id = payload.number
  const pr = await api(prPath(id))
  if (!isPullBase(pr) || !external(pr) || !sameLogin(pr.user.login, payload.user.login) ||
      pr.number !== id || pr.id !== payload.id || pr.locked !== false ||
      (opening ? pr.state !== 'open' || pr.merged !== false
        : pr.state !== 'closed' || pr.merged !== true || !instant(pr.merged_at))) return 'ignored'
  const phase = opening ? 'received' : 'merged'
  const path = issuePath(id)
  const marker = prMark(id, phase)
  const seen = list => commentedAfter(list, opening ? pr.created_at : pr.merged_at)
  const comments = await api(commentPath(path), { complete: true })
  if (!Array.isArray(comments)) return 'unknown-comments'
  if (ownsMark(comments, marker) || seen(comments)) return 'already-replied'
  if (opening) {
    const reviews = await api(prPath(id) + '/reviews?per_page=100', { complete: true })
    if (!Array.isArray(reviews)) return 'unknown-reviews'
    if (reviews.some(x => human(x) && ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'].includes(x.state)))
      return 'already-reviewed'
  }
  const links = await associatedIssues(api, pr)
  if (!links.length) return 'unlinked'
  const confirmed = closing
    ? (await Promise.all(links.map(async link => await confirmsClosure(lookupClose, pr, link) ? link : null))).filter(Boolean)
    : []
  return postOnce(api, path, marker, prBody(phase, pr, links, confirmed), seen)
}

export async function runLifecycle(eventName, event, { repository, api, note, lookupClose }) {
  if (repository !== repo || !matchRepo(event?.repository)) return 'invalid-repository'
  if (eventName === 'issue_comment') return replyToClaim(event, { api, note })
  if (eventName === 'pull_request_target') return replyToPull(event, { api, lookupClose })
  return 'ignored'
}

async function main() {
  const { GITHUB_EVENT_PATH, GITHUB_EVENT_NAME, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_STEP_SUMMARY } = process.env
  const event = JSON.parse(await readFile(GITHUB_EVENT_PATH, 'utf8'))
  const request = async (path, { method = 'GET', body, allowMissing, complete } = {}) => {
    const response = await fetch('https://api.github.com' + path, {
      method,
      headers: {
        authorization: 'Bearer ' + GITHUB_TOKEN,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28'
      },
      redirect: 'error',
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000)
    })
    if (allowMissing && response.status === 404) return null
    if (!response.ok) throw new Error('GitHub contributor lifecycle API returned HTTP ' + response.status)
    if (complete && /rel="next"/u.test(response.headers.get('link') ?? '')) return null
    const json = await response.json()
    return complete && !Array.isArray(json) ? null : json
  }
  const api = (path, options) => {
    if (!path.startsWith(apiRoot + '/') && !path.startsWith('/search/issues?'))
      throw new Error('Unexpected GitHub lifecycle path')
    return request(path, options)
  }
  // GraphQL transports this fixed public read query via POST. No event
  // content becomes a query; the issue number is a typed variable.
  const lookupClose = id => request('/graphql', {
    method: 'POST', body: { query: closeProofQuery, variables: { number: id } }
  })
  const note = text => appendFile(GITHUB_STEP_SUMMARY, text + '\n')
  const result = await runLifecycle(GITHUB_EVENT_NAME, event, {
    repository: GITHUB_REPOSITORY, api, note, lookupClose
  })
  await note('Contributor lifecycle: ' + result)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
