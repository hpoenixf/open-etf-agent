import test from 'node:test'
import assert from 'node:assert/strict'
import { parseClaim, runIntake, marker } from './claim-intake.mjs'

const repo = 'hpoenixf/fundlix'
const clean = () => ({
  action: 'created',
  repository: { full_name: repo },
  issue: { number: 17 },
  comment: { id: 99, body: '/claim', user: { login: 'new-reader', type: 'User' } },
  sender: { login: 'new-reader', type: 'User' },
})
function fixture(options = {}) {
  const calls = [], notes = []
  const { labels = ['good first issue'], assignees = [], assigned = [], markerExists = true } = options
  return { calls, notes, repo, note: msg => notes.push(msg), api: async (path, req) => {
    calls.push([path, req])
    if (req?.method === 'POST') return []
    if (path.includes('/labels/')) return markerExists ? { name: marker } : null
    if (path.includes('?')) return assigned
    return { state: 'open', assignees, labels: labels.map(name => ({ name })) }
  } }
}

test('plain claim marks only an existing review label and identifies original comment', async () => {
  const f = fixture()
  assert.equal(await runIntake(clean(), f), 'marked')
  assert.deepEqual(f.calls.at(-1), [
    '/repos/hpoenixf/fundlix/issues/17/labels',
    { method: 'POST', body: { labels: [marker] } }
  ])
  assert.match(f.notes[0], /#issuecomment-99.*not approval or assignment/)
})

test('malformed commands, PR comments, bots and untrusted author strings never call GitHub', async () => {
  for (const mutate of [
    e => { e.issue.pull_request = {} },
    e => { e.action = 'edited' },
    e => { e.comment.body = '/claim\n${{ secrets.GITHUB_TOKEN }}' },
    e => { e.comment.body = '/claim @someone' },
    e => { e.comment.body = '`/claim`' },
    e => { e.comment.user.type = 'Bot' },
    e => { e.sender.login = 'different-user' },
    e => { e.comment.user.login = e.sender.login = 'name](https://example.com)' },
  ]) {
    const e = clean(); mutate(e)
    assert.equal(parseClaim(e), null)
    const f = fixture()
    await runIntake(e, f); assert.equal(f.calls.length, 0)
  }
})

test('excluded labels, current assignment, another assignment and duplicates never update metadata', async () => {
  for (const [options, reason] of [
    [{ labels: ['good first issue', 'security'] }, 'not-intake-eligible'],
    [{ labels: ['help wanted'] }, 'not-intake-eligible'],
    [{ assignees: [{ login: 'other-reader' }] }, 'already-assigned'],
    [{ assigned: [{ state: 'open', assignees: [{ login: 'NEW-READER' }] }] }, 'existing-assignment-review'],
    [{ labels: ['ai-friendly', marker] }, 'already-marked'],
  ]) {
    const f = fixture(options)
    assert.equal(await runIntake(clean(), f), reason)
    assert.equal(f.calls.length, 2)
    assert.equal(f.calls.some(([,req]) => req?.method === 'POST'), false)
  }
})

test('recognized ai-friendly request with no review label records only a summary', async () => {
  const f = fixture({ labels: ['ai-friendly'], markerExists: false })
  assert.equal(await runIntake(clean(), f), 'summary-only')
  assert.match(f.notes[0], /no label was created/)
  assert.equal(f.calls.some(([,req]) => req?.method === 'POST'), false)
})

function autoFixture(intake = {}) {
  const calls = [], notes = []
  let assignees = []
  let replied = false
  const issue = {
    state: 'open',
    labels: ['good first issue', ...(intake.priority ? [] : ['claim:auto']), ...(intake.priority ? ['first-time-priority'] : [])].map(name => ({ name })),
    body: intake.body ?? '**Build / 实际功能**\n\n> **Claiming / 认领**: Open to everyone from publication. Comment before working and wait for a maintainer to confirm; one active claim per person.',
  }
  const e = clean()
  return { calls, notes, repo, note: msg => notes.push(msg), api: async (path, req) => {
    calls.push([path, req])
    if (req?.method === 'POST' && path.endsWith('/assignees')) {
      assignees = [{ login: intake.wrongAssignee ? 'someone-else' : e.comment.user.login }]
      return {}
    }
    if (req?.method === 'POST' && path.endsWith('/comments')) { replied = true; return {} }
    if (path.includes('/comments?')) return intake.comments ?? [e.comment, ...(replied ? [{ body: '<!-- fundlix-claim-approved:99 -->', user: { type: 'Bot' } }] : [])]
    if (path.startsWith('/search/issues?')) {
      assert.equal(new URL(path, 'https://api.github.com').searchParams.get('q'), 'repo:hpoenixf/fundlix is:pr is:merged author:new-reader')
      if (intake.searchError) throw new Error('HTTP 503')
      return 'search' in intake ? intake.search : { incomplete_results: false, total_count: 0, items: [] }
    }
    if (path.includes('/timeline?')) return intake.timeline === undefined ? [] : intake.timeline
    if (path.includes('/pulls?')) return intake.pulls ?? []
    if (path.includes('?state=')) return intake.assigned ?? []
    if (path.includes('/labels/')) return null
    return { ...issue, assignees }
  } }
}

test('opt-in Build can assign exactly one reader and verify readback before one fixed response', async () => {
  const f = autoFixture()
  assert.equal(await runIntake(clean(), f), 'approved')
  const writes = f.calls.filter(([,r]) => r?.method === 'POST')
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[0][1].body, { assignees: ['new-reader'] })
  assert.match(writes[1][1].body.body, /^可以开发。.*\n.*\nYou can start\./)
  assert.match(writes[1][1].body.body, /<!-- fundlix-claim-approved:99 -->$/)
  assert.equal(await runIntake(clean(), f), 'already-assigned')
  assert.equal(f.calls.filter(([,r]) => r?.method === 'POST').length, 2)
})

test('opt-in never replies on protected, competing, linked/draft PR or incomplete facts', async () => {
  for (const condition of [
    { comments: [clean().comment, { id: 100, body: '/claim', user: { type: 'User', login: 'other-reader' } }] },
    { timeline: [{ event: 'cross-referenced' }] },
    { timeline: null },
    { pulls: [{ title: 'Draft: fixes #17', draft: true, user: { login: 'another' } }] },
    { pulls: [{ title: 'FLX-17: already being built', draft: true, user: { login: 'another' } }] },
  ]) {
    const f = autoFixture(condition)
    await runIntake(clean(), f)
    assert.equal(f.calls.some(([,r]) => r?.method === 'POST'), false)
  }
})

test('assignment readback mismatch does not post approval or silently unassign', async () => {
  const f = autoFixture({ wrongAssignee: true })
  assert.equal(await runIntake(clean(), f), 'assignment-needs-review')
  assert.equal(f.calls.filter(([,r]) => r?.method === 'POST').length, 1)
})

test('the Build template used on current public issues is recognized without renumbering', async () => {
  const f = autoFixture({
    body: '**Task type / 任务类型:** Build / 实际功能\n\n### Claiming / 认领\nOpen to everyone from the start. / 发布即面向所有贡献者。 Comment `/claim` and wait for maintainer confirmation; one active claim per person.\n\nSynthetic fixture only.'
  })
  assert.equal(await runIntake(clean(), f), 'approved')
})

test('a first-time priority issue approves a newcomer without the Build opt-in', async () => {
  const f = autoFixture({
    priority: true,
    body: '**Task type / 任务类型:** AI-friendly maintenance / 欢迎 AI 辅助维护\n\n### Claiming / 认领\nFirst-time contributors have priority until the stated deadline.',
  })
  assert.equal(await runIntake(clean(), f), 'approved')
  const writes = f.calls.filter(([, r]) => r?.method === 'POST')
  assert.equal(writes.length, 2)
  assert.match(writes[1][1].body.body, /You can start/)
})

test('priority intake never assigns or approves returning or uncertain applicants, or collisions', async () => {
  for (const options of [
    { search: { incomplete_results: false, total_count: 1, items: [{}] } },
    { search: { incomplete_results: true, total_count: 0, items: [] } },
    { search: { incomplete_results: false, items: [] } },
    { searchError: true },
    { search: null },
    { pulls: [{ title: 'Draft fixes #17', user: { login: 'another' }, draft: true }] },
    { comments: [clean().comment, { body: '/claim', id: 100, user: { type: 'User', login: 'another' } }] },
  ]) {
    const f = autoFixture({ priority: true, ...options })
    assert.equal(await runIntake(clean(), f), 'summary-only')
    assert.equal(f.calls.some(([, r]) => r?.method === 'POST'), false)
  }
})
