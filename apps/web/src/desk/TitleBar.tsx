import { jumpKeys, openJump } from './Jump'
import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { keepPush, notifyState, pushProblem, pushing, turnNotifications, type NotifyState } from '../lib/notify'
import { ChevronDown } from 'lucide-react'
import { chooseTheme, type ThemeChoice } from '../lib/theme'
import { Cloud } from '../ui/Cloud'
import { Menu, type MenuEntry } from '../ui/Menu'
import { Bead } from '../ui/Signal'
import type { DeskData } from './DeskApp'
import { chooseDesk } from './choice'
import { deskHash, type DeskRoute } from './model'

/**
 * The title bar (desk.md, "Frame"): the mark and the Desk's name (a menu of
 * Desks when shared ones exist), then Work with how many need you, and the
 * menu with How I work, the theme and the way back to tnega.
 */
export function TitleBar({ data, route, theme, yourTurn, onSwitchDesk }: {
  data: DeskData
  route: DeskRoute
  theme: ThemeChoice
  yourTurn: number
  onSwitchDesk: () => void
}) {
  const { snapshot } = data
  const desks = snapshot.desks ?? []
  const current = desks.find(entry => entry.id === snapshot.desk.id)
  const deskName = !current || current.role === 'owner' ? 'Virga' : `${current.name}'s Desk`
  const workOpen = route.page === 'work'
  const go = (next: DeskRoute) => data.go(next)
  const [notify, setNotify] = useState<NotifyState>(() => notifyState())
  const [refused, setRefused] = useState<string | undefined>()
  // Push setup ends in the background: read its state again then, even when nothing else changed.
  const [, setPushRead] = useState(0)
  const pushChanged = () => { setRefused(pushProblem()); setPushRead(count => count + 1) }
  // The browser's permission can change in its own settings: read it again when you come back.
  useEffect(() => {
    const read = () => { setNotify(notifyState()); pushChanged() }
    void keepPush(api, read).then(read)
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [])

  const menu: MenuEntry[] = [
    { kind: 'head', label: 'How I work' },
    { kind: 'item', label: 'Jump to…', hint: jumpKeys(), onSelect: openJump },
    { kind: 'separator' },
    { kind: 'item', label: 'Sources', hint: 'where it listens', onSelect: () => go({ page: 'sources' }) },
    { kind: 'item', label: 'Rules', hint: 'who may ask', onSelect: () => go({ page: 'rules' }) },
    { kind: 'item', label: 'Forecast', hint: 'what it would take on', onSelect: () => go({ page: 'forecast' }) },
    { kind: 'item', label: 'People', hint: 'names you know', onSelect: () => go({ page: 'people' }) },
    { kind: 'separator' },
    { kind: 'head', label: 'Appearance' },
    { kind: 'radio', label: 'Light', checked: theme === 'light', onSelect: () => chooseTheme('light') },
    { kind: 'radio', label: 'Dark', checked: theme === 'dark', onSelect: () => chooseTheme('dark') },
    { kind: 'radio', label: 'Match the system', checked: theme === 'system', onSelect: () => chooseTheme('system') },
    { kind: 'separator' },
    { kind: 'item', label: 'Open tnega', onSelect: () => { location.href = '/' } },
  ]
  // Away from the screen: notifications in this browser, asked for only when you choose them.
  const refusal: MenuEntry[] = notify === 'on' && refused ? [{ kind: 'head', label: `${refused[0].toUpperCase()}${refused.slice(1)}.` }] : []
  if (notify !== 'unsupported') {
    menu.splice(menu.findIndex(entry => entry.kind === 'head' && entry.label === 'Appearance'), 0,
      notify === 'blocked'
        ? { kind: 'head', label: 'Notifications: the browser blocks them' }
        : { kind: 'item', label: notify === 'on' ? 'Stop notifications' : 'Notifications', hint: notify === 'on' ? (pushing() ? 'on, even with the tab closed' : 'on in this browser') : 'tell me when I am needed', onSelect: () => { void turnNotifications(notify !== 'on', api, pushChanged).then(state => { setNotify(state); pushChanged() }) } },
      ...refusal,
      { kind: 'separator' })
  }
  // What the Desk used is the owner's to see (desk.md, "Usage").
  const usage: MenuEntry = { kind: 'item', label: 'Usage', hint: 'tokens this month', onSelect: () => go({ page: 'usage' }) }
  if (data.snapshot.role !== 'member') menu.splice(menu.findIndex(entry => entry.kind === 'item' && entry.label === 'People') + 1, 0, usage)

  const deskMenu: MenuEntry[] = desks.map(entry => ({
    kind: 'radio',
    label: entry.role === 'owner' ? 'Your Desk' : `${entry.name}'s Desk`,
    checked: entry.id === snapshot.desk.id,
    onSelect: () => {
      chooseDesk(entry.role === 'member' ? entry.id : undefined)
      onSwitchDesk()
    },
  }))

  return (
    <header className="d-titlebar">
      <a className="d-brand" href={deskHash({ page: 'today' })} aria-label="Virga, the conversation">
        <Cloud size={22} />
        {desks.length <= 1 && <span>{deskName}</span>}
      </a>
      {desks.length > 1 && (
        <Menu label={`Desk: ${deskName}`} align="start" className="d-btn quiet d-desk-switch" button={<>{deskName}<ChevronDown size={14} aria-hidden /></>} entries={deskMenu} />
      )}
      <span className="grow" />
      <a className={`d-btn${workOpen ? ' pressed' : ''} d-work-button`} href={workOpen ? deskHash({ page: 'today' }) : deskHash({ page: 'work' })}
        aria-current={workOpen ? 'page' : undefined} aria-label={yourTurn > 0 ? `Work ${yourTurn}, ${yourTurn === 1 ? 'it needs' : 'they need'} you` : 'Work'}>
        {yourTurn > 0 && <span className="d-signal d-signal-you" aria-hidden><Bead /></span>}
        Work{yourTurn > 0 ? ' ' : ''}
        {yourTurn > 0 && <span className="d-count" aria-hidden>{yourTurn}</span>}
      </a>
      <Menu label="How I work" className="d-btn quiet" button={<>How I work<ChevronDown size={14} aria-hidden /></>} entries={menu} />
    </header>
  )
}
