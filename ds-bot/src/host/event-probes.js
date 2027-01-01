// A probe returns a bounded snapshot, never a command or a delivery target.
import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { SaxesParser } from 'saxes'
import { isPublicIpAddress } from '../../link.js'
import { httpsGetPinned, validateRegistryUrl } from './plugins/catalog.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
const clean = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 240)
const row = (id, title, version = id) => ({ key: digest(id), title: clean(title), version: digest(version) })
const validTag = value => typeof value === 'string' && /^(?:W\/)?"[!#-~]{0,126}"$/.test(value)
const signals = ['issues', 'events', 'pr_state', 'pr_ci', 'pr_review']

export function publicSource(kind, cfg, remote = false) {
  if (cfg.private || cfg.tokenSecret || cfg.authSecret || cfg.headers || cfg.apiBase) throw new Error('Expected a public source without credentials.')
  if (kind === 'github') {
    const { repo, prNumbers = [], watch = prNumbers?.length ? ['pr_state'] : ['issues', 'pr_state'] } = cfg
    if (typeof repo !== 'string' || !/^[\w-]{1,39}\/[\w.-]{1,100}$/.test(repo) || /\/\.{1,2}$/.test(repo)) throw new Error('Expected owner/repo.')
    if (!Array.isArray(watch) || !watch.length || watch.length > 5 || !watch.every(v => signals.includes(v))) throw new Error('Invalid GitHub signals.')
    if (!Array.isArray(prNumbers) || prNumbers.length > 3 || !prNumbers.every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('Specify up to three PR numbers.')
    if (!prNumbers.length && (watch.includes('pr_ci') || watch.includes('pr_review'))) throw new Error('Specify prNumbers for CI or reviews.')
    return { kind, repo: repo.toLowerCase(), watch: [...new Set(watch)].sort(), prNumbers: [...new Set(prNumbers)].sort((a, b) => a - b) }
  }
  if (kind === 'http' && cfg.mode === 'rss') kind = 'rss'
  if (kind !== 'rss' && !(kind === 'http' && cfg.mode === 'change' && !remote)) throw new Error('Expected github, rss or http with mode rss/change.')
  try {
    if (typeof cfg.url !== 'string' || cfg.url.length > 1024) throw new Error()
    const url = new URL(validateRegistryUrl(cfg.url))
    if (url.port || url.hash || !url.hostname.includes('.') || isIP(url.hostname) || url.hostname.startsWith('[') ||
      (remote && url.search) || [...url.searchParams.keys()].some(k => /key|auth|secret|pass|token|sign|code|session/i.test(k))) throw new Error()
    return { kind, url: url.href, ...(kind === 'http' ? { mode: 'change' } : {}) }
  } catch { throw new Error('Use a public HTTPS feed without credentials, custom ports or private parameters. Remote feeds cannot use queries.') }
}

export function feedRows(xml) {
  const parser = new SaxesParser({ xmlns: true })
  const items = []
  let depth = 0
  let entry
  let field
  parser.on('doctype', () => { throw new Error('Feed DTD is not supported.') })
  parser.on('opentag', tag => {
    depth++
    if (depth > 64 || (depth === 1 && !['rss', 'feed', 'RDF'].includes(tag.local))) throw new Error('Invalid feed.')
    if (!entry && ['item', 'entry'].includes(tag.local) && items.length < 100) entry = { depth }
    else if (entry && depth === entry.depth + 1 && ['guid', 'id', 'title', 'link'].includes(tag.local)) {
      field = tag.local
      if (field === 'link' && tag.attributes.href && (!tag.attributes.rel || tag.attributes.rel.value === 'alternate')) entry.link = tag.attributes.href.value
    }
  })
  const append = text => {
    if (field && (entry[field]?.length ?? 0) < 2048) entry[field] = ((entry[field] ?? '') + text).slice(0, 2048)
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    if (depth === entry?.depth) {
      const id = [entry.guid, entry.id, entry.link, entry.title].find(v => v?.trim())?.trim()
      if (id) items.push(row(id, entry.title || 'New feed item'))
      entry = undefined
    } else if (entry && depth === entry.depth + 1) field = undefined
    depth--
  })
  parser.write(xml).close()
  return items
}

// Require the complete DNS answer to be public, and use that very answer at
// socket creation. Never follow redirects or forward an ETag to another URL.
export async function publicLookup(host, opts, resolve = lookup) {
  const records = await resolve(host, opts)
  if (!records.length || records.some(r => !isPublicIpAddress(r.address))) throw new Error('Non-public feed address.')
  return records
}

async function githubRows({ repo, watch, prNumbers }, get) {
  const items = []
  const wants = name => watch.includes(name)
  const rest = async path => JSON.parse(await get('https://api.github.com/repos/' + repo + path))
  const list = async path => {
    const rows = await rest(path)
    if (!Array.isArray(rows)) throw new Error('Invalid GitHub response.')
    return rows
  }
  const pr = data => {
    const state = data.merged_at || data.pull_request?.merged_at ? 'merged' : data.draft && data.state === 'open' ? 'draft' : data.state
    items.push(row('pr:' + data.number, 'PR #' + data.number + ' ' + state + ': ' + data.title, state))
  }
  if (wants('issues') || (wants('pr_state') && !prNumbers.length)) {
    for (const d of await list('/issues?state=all&sort=updated&direction=desc&per_page=50')) {
      if (d.pull_request) {
        if (wants('pr_state') && !prNumbers.length) pr(d)
      } else if (wants('issues')) items.push(row('issue:' + d.number, 'Issue #' + d.number + ' ' + d.state + ': ' + d.title, [d.state, d.updated_at]))
    }
  }
  if (wants('events')) {
    for (const d of await list('/events?per_page=30')) items.push(row('event:' + d.id, d.type + ' · ' + d.actor?.login))
  }
  for (const n of prNumbers) {
    const path = '/pulls/' + n
    if (wants('pr_state') || wants('pr_ci')) {
      const data = await rest(path)
      if (data.number !== n) throw new Error('Unexpected pull request.')
      if (wants('pr_state')) pr(data)
      if (wants('pr_ci')) {
        const sha = data.head?.sha
        if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Missing commit.')
        const checks = await rest('/commits/' + sha + '/check-runs?per_page=100')
        const status = await rest('/commits/' + sha + '/status')
        const states = checks.check_runs.map(r => r.conclusion || r.status).sort()
        if (status.total_count) states.push(status.state)
        items.push(row('ci:' + n, 'PR #' + n + ' CI: ' + ([...new Set(states)].join(', ') || 'no checks'), [sha, states]))
      }
    }
    if (wants('pr_review')) {
      const reviews = await list(path + '/reviews?per_page=100')
      const last = reviews.at(-1)
      items.push(row('review:' + n, 'PR #' + n + ' review: ' + (last?.state ?? 'none'), reviews.map(r => [r.id, r.state])))
    }
  }
  return items
}

export async function publicProbe(source, etag, request = httpsGetPinned) {
  const github = source.kind === 'github'
  const conditional = !github || (!source.prNumbers.length && (source.watch.length === 1 || !source.watch.includes('events')))
  const signal = AbortSignal.timeout(12000)
  const unchanged = Symbol()
  let tag
  const get = async url => {
    const prior = conditional && validTag(etag) ? etag : undefined
    const res = await request(url, { dnsLookup: publicLookup, signal, etag: prior,
      accept: github ? 'application/vnd.github+json' : 'application/atom+xml, application/rss+xml, application/xml, */*' })
    if (prior && res.status === 304) throw unchanged
    if (res.status !== 200) throw new Error('Unexpected HTTP status.')
    if (conditional && validTag(res.etag)) tag = res.etag
    return res.text
  }
  try {
    const items = github ? await githubRows(source, get) : source.kind === 'rss'
      ? feedRows(await get(source.url)) : [row('page', 'Page changed', await get(source.url))]
    return { items, ...(tag ? { etag: tag } : {}) }
  } catch (error) {
    if (error === unchanged) return { unchanged: true }
    throw error
  }
}

export async function mailProbe(rt, bot, source) {
  const rows = await rt.mailWatchSearch(bot, source)
  return { items: rows.map(m => row([m.uid, m.date], '[' + m.uid + '] ' + m.from + ' — ' + m.subject)) }
}
