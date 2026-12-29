import { isNew, useSeen } from '../lib/seen'
import { useState } from 'react'
import { api } from '../lib/api'
import type { DeskWorkView } from '@virga/client/desk'
import { deskDock, deskWorkTouched } from '@virga/client/desk'
import { Signal } from '../ui/Signal'
import { deskHash, GROUP_TITLE, rowLine, shortTime, signalOf, stageLabel } from './model'

/** One Work as a row: its signal, its title (bold on your turn), one grey line, and a time when it has no bead. */
export function WorkRow({ view, now, current, fresh = false, doing }: { view: DeskWorkView; now: number; current?: boolean; fresh?: boolean; doing?: string | undefined }) {
  const kind = signalOf(view)
  const line = view.stage === 'tnega.working' && doing ? doing : rowLine(view)
  return (
    <a className={`d-work-row${kind === 'you' ? ' yours' : ''}${fresh ? ' fresh' : ''}`} href={deskHash({ page: 'work', workId: view.work.id })} aria-current={current ? 'page' : undefined}>
      <span className="d-work-row-text">
        {/* News you have not opened yet reads heavier, as an unread mail does (desk.md, "While you were away"). */}
        <span className="d-work-row-title">{view.work.title}{fresh && <span className="visually-hidden">, new</span>}</span>
        <span className="d-work-row-line">{line}</span>
      </span>
      <Signal kind={kind} label={stageLabel(view)} time={shortTime(deskWorkTouched(view), now)} />
    </a>
  )
}

/** How many ended Works the server sends unasked, and how many "Show older" reads. */
const SERVER_DONE = 100
/** The list offers a search field once it holds more Works than this. */
const FIND_FROM = 12
const OLDER_DONE = 1000

/**
 * All work (desk.md, "Work"): grouped by who has the ball. Your turn first in
 * rust, finished work folded to one line until asked.
 */
export function WorkList({ deskId, works, now, currentId, running }: { deskId: string; works: readonly DeskWorkView[]; now: number; currentId?: string | undefined; running?: Readonly<Record<string, string>> | undefined }) {
  const seen = useSeen(deskId)
  const [showDone, setShowDone] = useState(false)
  const [query, setQuery] = useState('')
  const [older, setOlder] = useState<{ works: DeskWorkView[]; error?: string; busy: boolean } | undefined>()
  // The server sends the latest 100 ended Works; older ones are read when asked for.
  const all = older ? [...works, ...older.works.filter(view => view.group === 'done' && !works.some(other => other.work.id === view.work.id))] : works
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = words.length ? all.filter(view => words.every(word => `${view.work.title} ${stageLabel(view)}`.toLowerCase().includes(word))) : all
  const groups = deskDock(found, { doneLimit: older ? OLDER_DONE : SERVER_DONE })
  // A search shows finished Works too, unfolded: that is usually what it is for.
  const openDone = showDone || words.length > 0
  const doneCount = works.filter(view => view.work.ended).length
  const loadOlder = () => {
    setOlder({ works: [], busy: true })
    api.deskWorks(undefined, { ended: OLDER_DONE }).then(
      result => setOlder({ works: result.works, busy: false }),
      caught => setOlder({ works: [], busy: false, error: caught instanceof Error ? caught.message : String(caught) }),
    )
  }
  // The server sent only the latest ended Works: a search says so and can read the older ones too.
  const canOlder = doneCount >= SERVER_DONE && !older?.works.length
  const olderButton = canOlder && (
    <div className="d-actions d-more">
      <button type="button" className="d-btn quiet small" disabled={older?.busy} onClick={loadOlder}>{words.length ? 'Look in older work too' : 'Show older'}</button>
      {older?.error && <span className="d-meta" role="alert">{older.error}</span>}
    </div>
  )
  // Kept while a search is typed, even if the list shrinks below the mark, so it can still be cleared.
  const finder = (all.length > FIND_FROM || query !== '') && (
    <div className="d-find">
      <label className="visually-hidden" htmlFor="d-find-work">Find a work</label>
      <input id="d-find-work" className="d-field" type="search" placeholder="Find a work" value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape' && query) { event.preventDefault(); setQuery('') } }} />
    </div>
  )
  if (groups.length === 0 && words.length > 0) {
    return <div className="d-work-list">{finder}<p className="d-meta d-find-none" role="status">No work called that{canOlder ? ' in the latest work' : ''}.</p>{olderButton}</div>
  }
  if (groups.length === 0) {
    return (
      <div className="d-empty">
        <p className="d-empty-title">No work yet</p>
        <p>When someone you allow mentions Virga, or you ask in the conversation, the work shows up here.</p>
      </div>
    )
  }
  return (
    <div className="d-work-list">
      {finder}
      {groups.map(group => {
        const done = group.group === 'done'
        return (
          <section key={group.group} className="d-work-group" aria-labelledby={`d-group-${group.group}`}>
            {done
              ? (
                <button type="button" id={`d-group-${group.group}`} className="d-group-head fold" aria-expanded={openDone} onClick={() => setShowDone(value => !value)}>
                  {GROUP_TITLE.done}<span className="n">{group.works.length}</span>
                  <span className="d-chevron" aria-hidden />
                </button>
              )
              : (
                <h3 id={`d-group-${group.group}`} className={`d-group-head${group.group === 'you' ? ' yours' : ''}`}>
                  {GROUP_TITLE[group.group]}<span className="n">{group.works.length}</span>
                </h3>
              )}
            {(!done || openDone) && group.works.map(view => <WorkRow key={view.work.id} view={view} now={now} current={view.work.id === currentId} fresh={view.work.id !== currentId && isNew(seen, view)} doing={view.assignment?.threadId ? running?.[view.assignment.threadId] : undefined} />)}
            {done && openDone && olderButton}
          </section>
        )
      })}
    </div>
  )
}
