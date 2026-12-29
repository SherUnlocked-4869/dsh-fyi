import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { addTopic, topicKey, type Scope, type State, type TopicList, type Topics } from '../core/state.js'

export function workspace(id: string, cwd?: string): Scope {
  const windows = cwd && /^(?:[a-z]:[\\/]|\\\\)/iu.test(cwd)
  const path = windows ? win32 : posix
  const normalized = cwd ? path.normalize(cwd).replace(/[\\/]$/u, '') : ''
  const key = cwd ? 'cwd:' + (windows ? normalized.toLowerCase() : normalized) : 'session:' + id
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 24)
  return { id: hash, label: cwd ? (path.basename(normalized) || normalized || '/') + ' · ' + hash.slice(0, 6) : '#' + hash.slice(0, 6) }
}

export function lists(state: State, id = 'global'): Topics {
  if (id === 'shared') return { seen: [], known: state.shared ?? [] }
  if (id === 'global') return { seen: state.seen, known: state.known }
  const bucket = state.scopes?.find(item => item.id === id)
  return { seen: bucket?.seen ?? [], known: bucket?.known ?? [] }
}

export function history(state: State, id: string): Topics {
  const { seen, known } = lists(state, id)
  const unique = new Map([...(state.shared ?? []), ...known].map(item => [topicKey(item), item]))
  return { seen: seen.filter(item => !unique.has(topicKey(item))), known: Array.from(unique.values()) }
}

export function replaceLists(state: State, scope: Scope, topics: Topics): State {
  if (scope.id === 'global') return { ...state, ...topics }
  if (scope.id === 'shared') return { ...state, shared: topics.known }
  const rest = (state.scopes ?? []).filter(item => item.id !== scope.id)
  const scopes = topics.known.length || topics.seen.length ? [{ ...scope, ...topics }, ...rest].slice(0, 64) : rest
  return { ...state, scopes }
}

export function record(state: State, scope: Scope, list: TopicList, line: string): State {
  const topics = lists(state, scope.id)
  return replaceLists(state, scope, { ...topics, [list]: addTopic(topics[list], line, true) })
}
