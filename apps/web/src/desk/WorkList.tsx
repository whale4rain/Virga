import { useState } from 'react'
import type { DeskWorkView } from '@virga/client/desk'
import { deskDock, deskWorkTouched } from '@virga/client/desk'
import { Signal } from '../ui/Signal'
import { deskHash, GROUP_TITLE, rowLine, shortTime, signalOf, stageLabel } from './model'

/** One Work as a row: its signal, its title (bold on your turn), one grey line, and a time when it has no bead. */
export function WorkRow({ view, now, current }: { view: DeskWorkView; now: number; current?: boolean }) {
  const kind = signalOf(view)
  const line = rowLine(view)
  return (
    <a className={`d-work-row${kind === 'you' ? ' yours' : ''}`} href={deskHash({ page: 'work', workId: view.work.id })} aria-current={current ? 'page' : undefined}>
      <span className="d-work-row-text">
        <span className="d-work-row-title">{view.work.title}</span>
        <span className="d-work-row-line">{line}</span>
      </span>
      <Signal kind={kind} label={stageLabel(view)} time={shortTime(deskWorkTouched(view), now)} />
    </a>
  )
}

/**
 * All work (desk.md, "Work"): grouped by who has the ball. Your turn first in
 * rust, finished work folded to one line until asked.
 */
export function WorkList({ works, now, currentId }: { works: readonly DeskWorkView[]; now: number; currentId?: string | undefined }) {
  const [showDone, setShowDone] = useState(false)
  const groups = deskDock(works, { doneLimit: 50 })
  if (groups.length === 0) {
    return (
      <div className="d-empty">
        <p className="d-empty-title">No work yet</p>
        <p>When someone you allow mentions tnega, or you ask in the conversation, the work shows up here.</p>
      </div>
    )
  }
  return (
    <div className="d-work-list">
      {groups.map(group => {
        const done = group.group === 'done'
        return (
          <section key={group.group} className="d-work-group" aria-labelledby={`d-group-${group.group}`}>
            {done
              ? (
                <button type="button" id={`d-group-${group.group}`} className="d-group-head fold" aria-expanded={showDone} onClick={() => setShowDone(value => !value)}>
                  {GROUP_TITLE.done}<span className="n">{group.works.length}</span>
                  <span className="d-chevron" aria-hidden />
                </button>
              )
              : (
                <h3 id={`d-group-${group.group}`} className={`d-group-head${group.group === 'you' ? ' yours' : ''}`}>
                  {GROUP_TITLE[group.group]}<span className="n">{group.works.length}</span>
                </h3>
              )}
            {(!done || showDone) && group.works.map(view => <WorkRow key={view.work.id} view={view} now={now} current={view.work.id === currentId} />)}
          </section>
        )
      })}
    </div>
  )
}
