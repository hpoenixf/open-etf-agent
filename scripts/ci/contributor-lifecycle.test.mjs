import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pullIssueRefs, runLifecycle } from './contributor-lifecycle.mjs'

const repository = 'hpoenixf/fundlix'
const metadata = { full_name: repository, id: 1434437757, private: false }
const root = '/repos/' + repository
const alice = { login: 'alice-reader', type: 'User' }
const owner = { login: 'hpoenixf', type: 'User' }
const bot = { login: 'github-actions[bot]', type: 'Bot' }
const created_at = '2026-12-18T12:00:00Z'
const merged_at = '2026-12-18T13:00:00Z'
const closed_at = '2026-12-18T13:00:01Z'
const pullNode = 'PR_example'
const steward = (body, when = created_at) => ({ user: owner, author_association: 'OWNER', body, created_at: when })
const claim = () => ({
  action: 'created', repository: metadata, issue: { number: 17 }, sender: alice,
  comment: { id: 99, user: alice, author_association: 'FIRST_TIME_CONTRIBUTOR', body: '/claim', created_at }
})
const issue = (options = {}) => ({
  number: 17, locked: false, state: 'open',
  repository_url: 'https://api.github.com' + root,
  labels: [{ name: 'good first issue' }], assignees: [], ...options
})
const pull = (options = {}) => ({
  id: 1950, node_id: pullNode, number: 50, title: 'Add a regression', body: '## Change\n\nCloses #17',
  base: { repo: metadata, ref: 'main' }, head: { repo: { full_name: 'alice-reader/fundlix' } },
  author_association: 'CONTRIBUTOR', user: alice, state: 'open', draft: false, locked: false,
  merged: false, created_at, ...options
})
const mergedPull = options => pull({ state: 'closed', merged: true, merged_at, ...options })
const event = (pr, action = 'opened') => ({ action, repository: metadata, number: 50, pull_request: pr })
const closeEvent = (options = {}) => ({
  __typename: 'ClosedEvent',
  createdAt: closed_at,
  closer: { __typename: 'PullRequest', id: pullNode, number: 50, repository: { nameWithOwner: repository } },
  ...options
})
const closeProof = (node = closeEvent(), issue = {}, extra = {}) => ({
  data: { repository: {
    nameWithOwner: repository,
    isPrivate: false,
    issue: { number: 17, state: 'CLOSED', timelineItems: { nodes: [node] }, ...issue }
  } },
  ...extra
})
const postsOf = (writes, path) => writes.filter(([route]) => route === path).map(([, req]) => req.body.body)
function fixture(options = {}) {
  const reads = [], writes = [], notes = [], closeReads = []
  const attempt = claim()
  const liveIssue = issue(options.issue)
  const livePull = pull(options.pr)
  const known = new Map([
    [17, options.claimComments === null ? null : [...(options.claimComments ?? [attempt.comment])]],
    [50, options.prComments === null ? null : [...(options.prComments ?? [])]]
  ])
  let next = 150
  const api = async (path, req = {}) => {
    if (req.method === 'POST') {
      writes.push([path, req])
      if (path === root + '/issues/17/assignees') {
        liveIssue.assignees = [{ login: options.wrongAssignee ?? alice.login }]
        return {}
      }
      if (path === root + '/issues/17/labels') {
        liveIssue.labels.push({ name: req.body.labels[0] })
        return {}
      }
      const id = Number(/\/issues\/([0-9]+)\/comments$/u.exec(path)?.[1])
      assert.ok(known.has(id), path)
      if (options.unknownWrite) throw Error('lost write')
      const row = { user: bot, body: req.body.body, id: ++next, created_at }
      known.get(id).push(row)
      if (options.lostAcknowledgement) throw Error('lost response')
      return row
    }
    reads.push(path)
    if (path.startsWith('/search/issues?'))
      return options.newcomer ?? { total_count: 0, incomplete_results: false, items: [] }
    if (path.startsWith(root + '/issues?')) return options.assigned ?? []
    if (path.startsWith(root + '/pulls?')) return options.otherPulls ?? []
    if (path.startsWith(root + '/labels/')) return options.markerExists === false ? null : { name: 'claim: review' }
    if (path === root + '/pulls/50') return livePull
    if (path === root + '/pulls/50/reviews?per_page=100')
      return options.reviews === null ? null : (options.reviews ?? [])
    if (path === root + '/issues/17/timeline?per_page=100') return options.timeline ?? []
    if (path === root + '/issues/17') return liveIssue
    const id = Number(/\/issues\/([0-9]+)\/comments\?per_page=100$/u.exec(path)?.[1])
    if (known.has(id)) return known.get(id)
    if (req.allowMissing) return null
    throw Error('Unexpected API read: ' + path)
  }
  const run = (name, value) => runLifecycle(name, value, {
    repository, api, note: text => notes.push(text), lookupClose: async number => {
      closeReads.push(number)
      if (options.closureReadFails) throw Error('timeline not readable')
      return options.closure
    }
  })
  return {
    reads, writes, notes, closeReads, liveIssue, livePull, run,
    claim: (value = attempt) => run('issue_comment', value),
    pr: (value = livePull, action) => run('pull_request_target', event(value, action)),
    claimPosts: () => postsOf(writes, root + '/issues/17/comments'),
    prPosts: () => postsOf(writes, root + '/issues/50/comments')
  }
}

test('a manual claim wait is one reply, not an assignment, and retries do not relabel it', async () => {
  const f = fixture()
  assert.equal(await f.claim(), 'replied')
  assert.match(f.claimPosts()[0], /waiting for maintainer review.*wait for confirmation/u)
  assert.match(f.claimPosts()[0], /fundlix-lifecycle:v1:claim:99/u)
  assert.equal(await f.claim(), 'already-replied')
  assert.equal(f.claimPosts().length, 1)
  assert.equal(f.writes.filter(([path]) => path.endsWith('/labels')).length, 1)
  assert.ok(f.writes.every(([path]) => !path.endsWith('/assignees')))
})

test('retains the existing narrow automatic claim approval without a second friendly reply', async () => {
  const f = fixture({ issue: {
    body: 'Starter first-time priority',
    labels: [{ name: 'good first issue' }, { name: 'first-time-priority' }]
  } })
  assert.equal(await f.claim(), 'approved')
  assert.deepEqual(f.liveIssue.assignees, [{ login: alice.login }])
  assert.match(f.claimPosts()[0], /You can start/u)
  assert.match(f.claimPosts()[0], /fundlix-claim-approved:99/u)
  assert.equal(await f.claim(), 'already-replied')
  assert.equal(f.claimPosts().length, 1)
})

test('does not re-acknowledge a real human reply or trust a contributor-supplied marker', async () => {
  const c = claim().comment
  const responded = fixture({ claimComments: [c, steward('Thanks, your claim is awaiting review.')] })
  assert.equal(await responded.claim(), 'already-replied')
  assert.equal(responded.writes.length, 0)
  const forged = fixture({ claimComments: [
    c, { ...c, id: 100, body: '<!-- fundlix-lifecycle:v1:claim:99 -->' }
  ] })
  assert.equal(await forged.claim(), 'replied')
  assert.equal(forged.claimPosts().length, 1)
})

test('offers distinct next steps for competing claims, existing assignees and other active claims', async () => {
  const c = claim().comment
  const variants = [
    [fixture({ claimComments: [c, { ...c, id: 100, user: { type: 'User', login: 'other-reader' } }] }),
      /competing claims.*wait for a maintainer/u],
    [fixture({ issue: { assignees: [{ login: 'other-reader' }] } }), /choose another unassigned issue/u],
    [fixture({ assigned: [{ number: 19, state: 'open', assignees: [alice] }] }), /finish your current claim/u],
    [fixture({ issue: { assignees: [alice] } }), /needs a maintainer check/u]
  ]
  for (const [f, message] of variants) {
    assert.equal(await f.claim(), 'replied')
    assert.match(f.claimPosts()[0], message)
    assert.doesNotMatch(f.claimPosts()[0], /You can start/u)
    assert.ok(f.writes.every(([path]) => !path.endsWith('/assignees')))
  }
})

test('an assignment readback failure never claims approval', async () => {
  const f = fixture({ wrongAssignee: 'someone-else', issue: {
    body: 'Starter first-time priority',
    labels: [{ name: 'good first issue' }, { name: 'first-time-priority' }]
  } })
  assert.equal(await f.claim(), 'replied')
  assert.match(f.claimPosts()[0], /already has an assignee/u)
  assert.doesNotMatch(f.claimPosts()[0], /You can start/u)
})

test('ordinary chat, owner/bot claims, other repositories, and locked/ineligible claims do not write', async () => {
  for (const change of [
    e => { e.comment.body = 'Can someone explain the code?' },
    e => { e.comment.author_association = 'OWNER' },
    e => { e.sender = e.comment.user = bot },
    e => { e.repository = { ...metadata, id: 1 } },
    e => { e.repository = { ...metadata, private: true } },
    e => { e.issue.pull_request = {} }
  ]) {
    const e = claim()
    change(e)
    const f = fixture()
    await f.claim(e)
    assert.deepEqual(f.writes, [])
  }
  for (const options of [
    { issue: { locked: true } }, { issue: { state: 'closed' } },
    { issue: { labels: [{ name: 'security' }, { name: 'good first issue' }] } },
    { claimComments: null },
    { claimComments: [] }
  ]) {
    const f = fixture(options)
    await f.claim()
    assert.deepEqual(f.writes, [])
  }
})

test('PR receipt points to Checks without claiming CI or review has started; ready event deduplicates', async () => {
  const f = fixture({ pr: { draft: true } })
  assert.equal(await f.pr(), 'replied')
  const first = f.prPosts()[0]
  assert.match(first, /https:\/\/github\.com\/hpoenixf\/fundlix\/pull\/50\/checks/u)
  assert.match(first, /still a draft.*waiting for approval/u)
  assert.doesNotMatch(first, /reviewed|checks passed|within [0-9]/u)
  f.livePull.draft = false
  assert.equal(await f.pr(undefined, 'ready_for_review'), 'already-replied')
  assert.equal(f.prPosts().length, 1)
})

test('a maintainer comment or submitted review supersedes an automated receipt', async () => {
  for (const options of [
    { prComments: [steward('Thanks, I saw this submission.')] },
    { reviews: [{ ...steward('Checked the behavior.'), state: 'APPROVED' }] }
  ]) {
    const f = fixture(options)
    const result = await f.pr()
    assert.match(result, /^already-/u)
    assert.deepEqual(f.prPosts(), [])
  }
})

test('only the latest GitHub close event with the exact PR identity attributes closure', async () => {
  const f = fixture({
    issue: { state: 'closed', state_reason: 'completed', closed_at },
    closure: closeProof()
  })
  assert.equal(await f.pr(), 'replied')
  assert.deepEqual(f.closeReads, [])
  Object.assign(f.livePull, mergedPull())
  assert.equal(await f.pr(undefined, 'closed'), 'replied')
  assert.match(f.prPosts()[1], /Merged\. Thanks.*Closed issue: \[#17\]/u)
  assert.equal(await f.pr(undefined, 'closed'), 'already-replied')
  assert.equal(f.prPosts().length, 2)
  assert.deepEqual(f.closeReads, [17])
})

test('a later closure by another actor, stale or partial evidence, reopen, and unavailable timeline never claim closure', async () => {
  const exact = closeEvent()
  for (const overrides of [
    {},
    { closureReadFails: true },
    { closure: closeProof(closeEvent({ closer: null })) },
    { closure: closeProof(closeEvent({ closer: { ...exact.closer, id: 'PR_other' } })) },
    { closure: closeProof(closeEvent({ closer: { ...exact.closer, number: 51 } })) },
    { closure: closeProof(closeEvent({ closer: { ...exact.closer, repository: { nameWithOwner: 'other/fundlix' } } })) },
    { closure: closeProof(closeEvent({ createdAt: merged_at })) },
    { closure: closeProof({ __typename: 'ReopenedEvent' }) },
    { closure: closeProof(exact, { state: 'OPEN' }) },
    { closure: closeProof(exact, { number: 18 }) },
    { closure: closeProof(exact, {}, { errors: [{ message: 'partial' }] }) },
    { closure: closeProof(), pr: mergedPull({ node_id: null }) }
  ]) {
    const f = fixture({
      issue: { state: 'closed', state_reason: 'completed', closed_at },
      pr: mergedPull(), ...overrides
    })
    assert.equal(await f.pr(undefined, 'closed'), 'replied')
    assert.match(f.prPosts()[0], /^Merged\. Thanks.*Related follow-up: \[#17\]/u)
    assert.doesNotMatch(f.prPosts()[0], /Closed issue/u)
  }
})

test('partial, still-open, and preexisting closures are links, not closure claims', async () => {
  for (const opts of [
    { issue: { state: 'open' } },
    { issue: { state: 'closed', state_reason: 'completed', closed_at: created_at } },
    { pr: { body: 'Closes #17\nRefs #17' }, issue: {
      state: 'closed', state_reason: 'completed', closed_at: merged_at
    } },
    { issue: { state: 'closed', state_reason: 'not_planned', closed_at: merged_at } }
  ]) {
    const f = fixture({ ...opts, pr: mergedPull(opts.pr) })
    assert.equal(await f.pr(undefined, 'closed'), 'replied')
    assert.match(f.prPosts()[0], /Related follow-up: \[#17\]/u)
    assert.doesNotMatch(f.prPosts()[0], /Closed issue/u)
  }
})

test('closed-only, stale, self-authored, unknown, unlinked and cross-repository PR events are quiet', async () => {
  const variants = [
    [fixture({ pr: { state: 'closed' } }), pull({ state: 'closed' }), 'closed'],
    [fixture(), mergedPull(), 'closed'],
    [fixture({ pr: { body: 'Closes other/project#17' } }), undefined, 'opened'],
    [fixture({ pr: { body: 'Closes #999' } }), undefined, 'opened'],
    [fixture({ pr: { author_association: 'COLLABORATOR' } }), undefined, 'opened'],
    [fixture({ pr: { user: bot } }), undefined, 'opened'],
    [fixture({ pr: { base: { ref: 'dev', repo: metadata } } }), undefined, 'opened'],
    [fixture({ reviews: null }), undefined, 'opened'],
    [fixture({ prComments: null }), undefined, 'opened']
  ]
  for (const [f, input, action] of variants) {
    await f.pr(input, action)
    assert.deepEqual(f.writes, [])
  }
})

test('issue parser does not treat quoted code, foreign URLs, arbitrary mentions or partial work as closing', () => {
  const body = [
    'Examples are not a connection: #16',
    '> Closes #18',
    '\x60\x60\x60md',
    'Closes #20',
    '\x60\x60\x60',
    'Closes https://github.com/not-our-repo/fundlix/issues/21',
    'Closes hpoenixf/fundlix#17.',
    'Partially addresses #22',
    'Refs https://github.com/hpoenixf/fundlix/issues/23'
  ].join('\n')
  assert.deepEqual(pullIssueRefs({ title: 'FLX-24: Follow up', body }), [
    { id: 17, closes: true }, { id: 22, closes: false },
    { id: 23, closes: false }, { id: 24, closes: false }
  ])
})

test('uncertain POST is checked without a blind retry; a failed or unreadable update remains unknown', async () => {
  const recovered = fixture({ lostAcknowledgement: true })
  assert.equal(await recovered.pr(), 'reply-reconciled')
  assert.equal(await recovered.pr(), 'already-replied')
  assert.equal(recovered.prPosts().length, 1)
  const unknown = fixture({ unknownWrite: true })
  await assert.rejects(unknown.pr(), /outcome unknown; no automatic retry/u)
  assert.equal(unknown.prPosts().length, 1)
})

test('privileged workflow pins trusted code, never fetches fork code, and verifies synthetic tests read-only', () => {
  const yaml = readFileSync(new URL('../../.github/workflows/claim-intake.yml', import.meta.url), 'utf8')
  const writer = yaml.split('  acknowledge_pull:\n')[1]
  const check = yaml.split('  verify:\n')[1].split('  intake:\n')[0]
  assert.match(yaml, /pull_request_target:\n    types: \[opened, ready_for_review, closed\]/u)
  assert.match(writer, /github\.event\.pull_request\.base\.ref == 'main'/u)
  assert.match(writer, /ref: \$\{\{ github\.sha \}\}/u)
  assert.match(writer, /persist-credentials: false/u)
  assert.match(writer, /user\.type == 'User'/u)
  assert.match(writer, /issues: write/u)
  assert.doesNotMatch(writer, /pull-requests: write|contents: write|\.head\.|npm|workflow_run|github\.event\.pull_request\.body/u)
  assert.doesNotMatch(check, /issues: write|GITHUB_TOKEN:|contents: write/u)
})
