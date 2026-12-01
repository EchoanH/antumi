import { flagOf, numberOrNull, recordsOf, textOf, textOrNull } from '../link/json'
import type { JsonValue } from '../link/json'
import type { Todo } from './chat'

// The agent's own checklist for the turn (a todos item, and the stage state's copy of it), as the
// desktop's ChatTodos shows it: how far along, and the step under way in the words it uses then.
export function checklistDone(todos: Todo[]): number {
  return todos.filter((todo: Todo) => todo.status === 'completed').length
}

export function currentStep(todos: Todo[]): string | null {
  const step = todos.find((todo: Todo) => todo.status === 'in_progress')
  return step === undefined ? null : step.activeForm ?? step.content
}

// While steps remain: the dock shows how far along, and opens onto the list.
export function checklistOpen(todos: Todo[]): boolean {
  return todos.length > 0 && checklistDone(todos) < todos.length
}

// A conversation's to-dos as core keeps them (protocol todos.ts): what the agent wrote down for
// the user to do later, and what the user added, in titled groups. Read without zod, leniently: an
// item with no id or text is left out, as is a group with no id.
export interface TodoEntry {
  id: string
  text: string
  // user or agent: who it falls to.
  owner: string
  done: boolean
}

export interface TodoGroup {
  id: string
  title: string
  note: string | null
  items: TodoEntry[]
  updatedAt: number
}

export function parseTodoGroups(value: JsonValue | undefined): TodoGroup[] {
  const groups: TodoGroup[] = []
  for (const record of recordsOf(value)) {
    const id = textOrNull(record['id'])
    if (id === null) continue
    const items: TodoEntry[] = []
    for (const item of recordsOf(record['items'])) {
      const itemId = textOrNull(item['id'])
      const text = textOrNull(item['text'])
      if (itemId === null || text === null) continue
      items.push({ id: itemId, text: text, owner: textOf(item['owner'], 'user') === 'agent' ? 'agent' : 'user', done: flagOf(item['done']) })
    }
    groups.push({ id: id, title: textOf(record['title'], ''), note: textOrNull(record['note']), items: items, updatedAt: numberOrNull(record['updatedAt']) ?? 0 })
  }
  return groups
}

// A group is done once it has items and every one is ticked, as todoGroupDone says.
export function todoGroupDone(group: TodoGroup): boolean {
  return group.items.length > 0 && group.items.every((item: TodoEntry) => item.done)
}

export function openTodoCount(groups: TodoGroup[]): number {
  let count = 0
  for (const group of groups) count += group.items.filter((item: TodoEntry) => !item.done).length
  return count
}

// One side of the phone's to-do list: what is left ('open') or what is ticked ('done'). Each group
// keeps only its items on that side, in order, and a group with none there is left out; the group's
// own count and box still read the whole group.
export interface TodoView {
  group: TodoGroup
  items: TodoEntry[]
}

export function todoView(groups: TodoGroup[], side: string): TodoView[] {
  const done = side === 'done'
  const out: TodoView[] = []
  for (const group of groups) {
    const items = group.items.filter((item: TodoEntry) => item.done === done)
    if (items.length > 0) out.push({ group: group, items: items })
  }
  return out
}

export function doneTodoCount(groups: TodoGroup[]): number {
  let count = 0
  for (const group of groups) count += group.items.filter((item: TodoEntry) => item.done).length
  return count
}
