import { createElement as h, Fragment, useEffect, useRef, useState } from 'react'
import { t } from './i18n.js'
import { failureText } from './error-text.js'
import { isMainOf } from './sources.js'
import { SettingSection, SettingRow, SwitchRow, SelectMenu, EmptyState, SearchInput, StatusAlert } from './ui/controls.js'

const filters = {
  session: 'turn_done, idle, reply, blocked, error, part_switch',
  room: 'message, member_done, goal_change, task_change',
  work: 'completed, blocked, failed, stale',
}
const sources = () => ({ session: t('Session'), room: t('Group chat'), work: t('Task'), watchdog: t('Stall alert'), github: 'GitHub', rss: 'RSS / Atom', http: 'HTTPS', mail: t('Mail'), folder: t('Folder'), push: 'API · Push' })
const modes = () => ({ notify: t('Inbox'), context: t('Context'), wake: t('Wake Bot') })
const states = () => ({ active: t('Active'), error: t('Error'), paused: t('Paused'), completed: t('Completed') })
const button = (label, onClick, disabled = false) => h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled, onClick }, label)
const buttons = (...children) => h('div', { className: 'bt-actions' }, ...children)
const options = rows => rows.map(([value, label]) => ({ value, label }))
const botOptions = bots => bots.map(b => [b.id, b.name || b.id])
const split = value => (value || '').split(/[,，\s]+/).filter(Boolean)
const remoteAllowed = (d, roster) => isMainOf(roster, d.botId) && (['rss', 'session', 'work'].includes(d.kind) || (d.kind === 'github' && !d.private))

// Construct each selector from scratch: switching sources cannot carry over
// a hidden path, mailbox filter or reader from the previous form.
export function watchBody(d, roster) {
  const delivery = { botId: d.botId, name: d.name, intervalSec: Number(d.intervalSec), maxPerHour: Number(d.maxPerHour ?? 12), mode: d.mode, once: !!d.once }
  if (d.id) return { ...delivery, id: d.id }
  const { kind } = d
  if (filters[kind] || kind === 'watchdog') {
    const bot = remoteAllowed(d, roster) && d.bot
    const config = {}
    if (kind === 'room') config.roomId = d.roomId
    if (kind === 'session' && !bot) config.botId = d.sourceBot || d.botId
    if (kind === 'work' || kind === 'watchdog') {
      const work = d.workId?.trim()
      if (work) config[!bot && work.startsWith('#') ? 'workRef' : 'workId'] = work
      if (!bot && d.staleAfterSec) config.staleAfterSec = Number(d.staleAfterSec)
    }
    if (filters[kind] && d.events?.trim()) config.events = split(d.events)
    return { ...delivery, kind, config, ...(bot ? { bot } : {}) }
  }
  if (kind !== 'http' && d.only?.trim()) delivery.only = d.only.split(/[,，;；\n]/).map(s => s.trim()).filter(Boolean)
  if (kind === 'push') return { ...delivery, kind, config: { match: { sourceId: d.sourceId?.trim() || '', eventTypes: split(d.eventTypes) } } }
  const config = kind === 'github'
    ? { repo: d.repo?.trim(), private: !!d.private, prNumbers: split(d.numbers).map(Number), ...(d.signals ? { watch: split(d.signals) } : {}) }
    : kind === 'mail' ? { account: d.account?.trim(), folder: d.folder?.trim() || 'INBOX', from: d.from?.trim() || undefined, subject: d.subject?.trim() || undefined, unreadOnly: d.unreadOnly !== false }
      : kind === 'folder' ? { path: d.path?.trim() || '.', extensions: split(d.extensions) }
        : { url: d.url?.trim(), ...(kind === 'http' ? { mode: 'change' } : {}) }
  return { ...delivery, kind, config, ...(remoteAllowed(d, roster) && d.bot ? { bot: d.bot } : {}) }
}

function WatchEditor({ roster, bots, draft: d, change, save, busy }) {
  const set = key => value => change({ ...d, [key]: value, ...(['botId', 'kind', 'private'].includes(key) ? { bot: '', sourceBot: '', roomId: '', events: '', only: '' } : {}) })
  const field = (key, label, placeholder, type = 'text') => h(SettingRow, { label, asLabel: true },
    h('input', { className: 'bt-bs-input', value: d[key] ?? '', placeholder, type, disabled: busy,
      ...(key === 'maxPerHour' ? { min: 1, max: 120 } : type === 'number' ? { min: 60, max: 86400 } : {}), onChange: e => set(key)(e.target.value) }))
  const select = (key, label, rows) => h(SettingRow, { label },
    h(SelectMenu, { label, options: options(rows), value: d[key] ?? '', disabled: busy, onChange: set(key) }))
  const toggle = (key, label, hint) => h(SwitchRow, { label, hint, on: !!d[key], disabled: busy, onChange: set(key) })
  const readers = roster.bots.filter(b => b.origin === 'joined' && b.worker?.home === 'remote' && b.worker.online !== false)
  return h(SettingSection, { title: d.id ? t('Edit') : t('Add watch') },
    !d.id && h(Fragment, null,
      select('botId', t('Bot'), botOptions(bots)),
      select('kind', t('Source'), Object.entries(sources())),
      d.kind === 'session' && !d.bot && isMainOf(roster, d.botId) && select('sourceBot', t('Session'), [['', t('Local')], ...botOptions(bots.filter(b => !b.private))]),
      d.kind === 'room' && select('roomId', t('Group chat'), (roster.rooms ?? []).filter(r => r.members?.includes(d.botId)).map(r => [r.id, r.name || r.id])),
      (d.kind === 'work' || d.kind === 'watchdog') && field('workId', t('Task'), d.bot ? 'workId' : 'workId / #ref'),
      (d.kind === 'work' || d.kind === 'watchdog') && !d.bot && field('staleAfterSec', t('Stall threshold (seconds)'), '900', 'number'),
      filters[d.kind] && field('events', t('Activity'), filters[d.kind]),
      d.kind === 'github' && h(Fragment, null,
        field('repo', t('Repository'), 'owner/repo'),
        toggle('private', t('Private'), t('Use the local GitHub connector')),
        field('numbers', 'PR #', '17, 24'),
        field('signals', t('GitHub event'), 'issues, pr_state, events, pr_ci, pr_review')),
      d.kind === 'mail' && h(Fragment, null,
        field('account', t('Account'), 'name@example.org'), field('folder', t('Folder'), 'INBOX'), field('from', t('From')), field('subject', t('Subject')),
        toggle('unreadOnly', t('Unread only'))),
      d.kind === 'folder' && h(Fragment, null,
        field('path', t('Relative to working folder'), '.'), field('extensions', t('File extensions'), 'md, pdf')),
      (d.kind === 'rss' || d.kind === 'http') && field('url', 'URL', 'https://…'),
      d.kind === 'push' && h(Fragment, null, field('sourceId', 'sourceId'), field('eventTypes', 'eventTypes', 'build.failed, deployment.ready')),
      ['github', 'mail', 'folder', 'rss', 'push'].includes(d.kind) && field('only', t('Match any keyword'), 'iOS, docs, CI'),
      remoteAllowed(d, roster) && readers.length > 0 && select('bot', t('Runs on'), [['', t('Local')], ...botOptions(readers)])),
    field('name', t('Name')), field('intervalSec', t('Interval (seconds)'), '60–86400', 'number'),
    field('maxPerHour', t('Hourly limit'), '12', 'number'),
    select('mode', t('Mode'), Object.entries(modes())), toggle('once', t('Once')),
    h(SettingRow, { label: d.id ? d.name : t('First check sets a baseline') }, buttons(button(t('Cancel'), () => change(null), busy),
      button(t('Save'), () => save(watchBody(d, roster)), busy || !d.botId || !(d.intervalSec >= 60 && d.intervalSec <= 86400)))))
}

const paceState = status => ({ held: t('Paused'), active: t('Active'), running: t('Running'), waiting: t('Waiting') })[status]
function DutyRow({ row, name, save, locked }) {
  const [edit, setEdit] = useState(null)
  const ref = { botId: row.botId, revision: row.revision }
  const when = slot => [new Date(slot.at).toLocaleString(), slot.plan].filter(Boolean).join(' · ')
  const hint = [row.running && t('Running'), row.held && t('Paused'), row.text,
    row.on && !row.held && row.look && t('Next check') + ': ' + when(row.look),
    row.today && t('Results / tokens today') + ': ' + row.today.results + ' / ' + row.today.tokens].filter(Boolean).join(' · ')
  return h(Fragment, null,
    h(SettingRow, { label: name, hint, stack: true }, buttons(
      row.on && button(row.held ? t('Resume') : t('Pause'), () => save({ ...ref, action: row.held ? 'resume' : 'hold' }), locked || !!edit),
      button(t('Edit'), () => setEdit({ ...ref, action: 'set', on: row.on, text: row.text }), locked || !!edit))),
    edit && h(Fragment, null,
      h(SwitchRow, { label: t('Proactive work'), on: edit.on, disabled: locked, onChange: on => setEdit({ ...edit, on }) }),
      h(SettingRow, { label: t('Responsibility'), asLabel: true, stack: true },
        h('textarea', { className: 'bt-bs-input', value: edit.text, disabled: locked, maxLength: 2000, placeholder: t('Leave blank to ask for a suggestion'),
          onChange: e => setEdit({ ...edit, text: e.target.value }) })),
      buttons(button(t('Cancel'), () => setEdit(null), locked), button(t('Save'), () => save(edit, () => setEdit(null)), locked))),
    row.next && h(SettingRow, { label: t('Scheduled return'), hint: when(row.next) },
      button(t('Cancel'), () => save({ ...ref, action: 'cancel', returnId: row.next.id }), locked)))
}

export function EventCenter({ roster, actions, start, active }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [draft, change] = useState(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(null)
  const [detail, setDetail] = useState(null)
  const [query, search] = useState('')
  const [filter, setFilter] = useState('')
  const seq = useRef(0)
  const latest = useRef(actions)
  latest.current = actions
  const refresh = async () => {
    const n = ++seq.current
    try {
      const result = await latest.current.eventCenter()
      if (n === seq.current) { setData(result); setError('') }
    } catch (err) {
      if (n === seq.current) { setData(null); setError(failureText(err)) }
    }
  }
  useEffect(() => {
    if (!actions.eventCenter) return
    void refresh()
    const timer = active ? setInterval(refresh, 30000) : undefined
    return () => { clearInterval(timer); seq.current++ }
  }, [active])
  if (!actions.eventCenter) return null
  const run = async work => {
    if (busy) return
    setBusy(true)
    setError('')
    try { await work() } catch (err) { setError(failureText(err)) } finally { setBusy(false) }
  }
  const write = (action, body) => run(async () => {
    await action(body)
    setConfirm(null)
    if (action === actions.watchSave) change(null)
    await refresh()
  })
  const locked = busy || !!roster.readOnly
  const bots = roster.bots.filter(b => b.origin !== 'joined' && b.origin !== 'peer' && b.type !== 'remote-worker')
  const owner = id => roster.bots.find(b => b.id === id)?.name || id
  const matches = row => (!filter || row.botId === filter) && [row.name, owner(row.botId), row.kind, sources()[row.kind], row.node, states()[row.status]].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  const watches = data?.watches.filter(matches) ?? []
  const events = (data?.events.filter(matches) ?? []).sort((a, b) => Number(b.id === start) - Number(a.id === start))
  const add = () => change({ kind: 'github', botId: bots[0]?.id, intervalSec: 300, maxPerHour: 12, mode: 'notify', unreadOnly: true })
  return h(Fragment, null,
    h(SettingSection, { title: t('Event center'), action: buttons(button(t('Refresh'), refresh, busy), button(t('Add watch'), add, locked || !bots.length || !!draft)) },
      h(SettingRow, { label: t('Search events') }, buttons(
        h(SelectMenu, { label: t('Bot'), value: filter, onChange: setFilter, options: options([['', t('All Bots')], ...botOptions(bots)]) }),
        h(SearchInput, { value: query, onChange: search, label: t('Search events') }))),
      h(StatusAlert, { error })),
    !!data?.duties?.length && h(SettingSection, { title: t('Proactive work') },
      data.duties.filter(matches).map(row => h(DutyRow, { key: row.botId, row, name: owner(row.botId), locked,
        save: (body, done) => run(async () => { await actions.initiativeSave(body); done?.(); await refresh() }) }))),
    draft && h(WatchEditor, { roster, bots, draft, change, busy: locked, save: body => write(actions.watchSave, body) }),
    h(SettingSection, { title: t('Watches') },
      !watches.length && h(EmptyState, null, !data && !error ? t('Loading…') : t('No watches')),
      watches.map(w => {
        const ref = { botId: w.botId, id: w.id }
        const paused = w.status === 'paused' || w.held
        const done = w.status === 'completed'
        const hint = [owner(w.botId), sources()[w.kind], w.private && t('Private'), w.node || t('Local'), states()[w.status],
          w.held && t('Paused'), w.only?.join(', '), modes()[w.mode], w.once && t('Once'), w.intervalSec + ' s', w.pauseReason === 'rate_limit' && t('Rate limited'), w.attempts && t('Retry') + ': ' + w.attempts, w.lastCheckedAt && t('Last check') + ': ' + new Date(w.lastCheckedAt).toLocaleString(), w.error].filter(Boolean).join(' · ')
        return h(SettingRow, { key: w.id, label: confirm === w.id ? t('Delete {name}?', { name: w.name }) : w.name, hint, stack: true },
          confirm === w.id ? buttons(button(t('Cancel'), () => setConfirm(null)), button(t('Delete'), () => write(actions.watchDelete, ref), locked))
            : buttons(!done && !paused && button(t('Run check now'), () => write(actions.watchPoll, ref), locked || w.busy),
              w.pauseReason && button(t('Replay event'), () => write(actions.watchReplay, { ...ref, eventId: w.pendingId }), locked),
              !done && !w.pauseReason && !w.held && button(paused ? t('Resume') : t('Pause'), () => write(actions.watchSave, { ...ref, paused: !paused }), locked),
              !done && button(t('Edit'), () => change(w), locked || w.pending || !!draft), button(t('Delete'), () => setConfirm(w.id), locked)))
      })),
    h(SettingSection, { title: t('Recent events') },
      !events.length && h(EmptyState, null, t('No events')),
      events.map(e => {
        const ref = { botId: e.botId, id: e.id }
        const open = detail?.id === e.id
        const hint = [owner(e.botId), sources()[e.kind] ?? e.kind, e.node, new Date(e.at).toLocaleString(),
          e.status || (t('Changes') + ': ' + e.count), e.pending && t('Pending delivery'), e.unread && t('Unread activity')].filter(Boolean).join(' · ')
        return h(SettingRow, { key: e.id, label: e.name, hint, stack: true },
          buttons(button(open ? t('Hide details') : t('Details'), () => run(async () => setDetail(open ? null : await actions.eventRead(ref))), busy),
            e.unread && button(t('Mark as read'), () => write(actions.eventAck, ref), locked)),
          open && h('ul', null, detail.titles.map((title, i) => h('li', { key: i }, title)),
            detail.aside?.titles.map((title, i) => h('li', { key: 'aside-' + i }, title)),
            detail.tasks?.map(task => h('li', { key: task.taskId }, [task.taskId, task.botId, task.prevStatus, task.status].filter(Boolean).join(' → ')))))
      })),
    !!data?.nodes.length && h(SettingSection, { title: t('Remote nodes') },
      data.nodes.map(n => h(SettingRow, { key: n.botId, label: owner(n.botId) + ' · ' + n.node,
        hint: [n.online ? t('Online') : t('Offline'), n.initiative && t('Proactive work') + ': ' + paceState(n.initiative),
          t('Active') + ': ' + n.active, t('Paused') + ': ' + n.paused, t('Error') + ': ' + n.error].filter(Boolean).join(' · ') }))))
}
