import { DEFAULT_KEEP, Detector, LABEL } from './detect'
import type { Detect } from './detect'
import { validateModel } from './model'
import type { ModelConfig } from './model'

// Pure masking logic: no engine calls, so it is testable on its own.
// You choose every placeholder yourself, so the same name always becomes the
// same placeholder. Nothing remembers what was swapped or where.

export type Entry = {
  // An exact name, matched ignoring case. Several rows may share a
  // placeholder; the first of them is the spelling it turns back into.
  real?: string
  // Or a regular expression (an IBAN, a tax ID). Masked, never turned back.
  pattern?: string
  // What the model sees instead, e.g. CLIENT_3. Any text you like; leave it
  // blank ("") to remove the name altogether, never turned back.
  placeholder: string
  wholeWord?: boolean
  // false keeps the placeholder even in files Claude writes, so the name never
  // lands in code, comments, file names or test data. Default true.
  toFiles?: boolean
  // Mask this row only when one of these also appears in the same message or
  // file: a name from the list (any spelling of it counts), its placeholder, or
  // other text. On its own the name is left as it is.
  onlyWith?: string[]
}

export type Config = {
  enabled?: boolean
  wholeWord?: boolean
  restoreInTools?: string[]
  onLeak?: 'block' | 'warn' | 'off'
  blockBinaryFiles?: boolean
  // Refuse a message with a pasted picture, which cannot be masked. Default true.
  blockPictures?: boolean
  // Built-in detectors, each on unless set to false.
  detect?: Detect
  // Values the detectors leave alone (exact, or "*@domain").
  keep?: string[]
  // Folders of real client data Claude may never open.
  blockedFolders?: string[]
  // Show the real names again in replies on your screen, marked 🔒. Default true.
  showRealNames?: boolean
  // Placeholders that are real words in their own right (SAP always is): names
  // are masked to them but they are never turned back, on screen or in tools.
  keepAsIs?: string[]
  // Start every session with masking on. Default false: masking is off until
  // you switch it on for a session from the band above the prompt.
  startOn?: boolean
  // Refuse a Write that would replace a file whose listed names or personal
  // data the new text no longer carries: Claude only ever saw them as
  // placeholders, so a full rewrite would lose them for good. Default true.
  guardOverwrites?: boolean
  // Before Claude reads or edits a text file, mask the file itself on disk, so
  // what Claude sees and what the file holds are the same and nothing ever
  // needs turning back. Default false. With it on, "guardOverwrites" has no
  // work to do and is skipped.
  maskFilesInPlace?: boolean
  // With "maskFilesInPlace", keep a copy of each file as it was before it was
  // first masked, in the list's private folder, which Claude cannot open.
  // Default true; false keeps no copy anywhere.
  keepOriginals?: boolean
  // Folders whose files are never rewritten on disk, even with
  // "maskFilesInPlace" ("~/" allowed). What Claude reads from them is still
  // masked on the way in, as without that option.
  keepOnDisk?: string[]
  // When set, files are rewritten on disk ("maskFilesInPlace" and
  // /client-mask-folder) only inside these folders ("~/" allowed); everything
  // else is never rewritten, and what Claude reads from it is still masked on
  // the way in. "keepOnDisk" still wins inside them.
  maskOnDiskIn?: string[]
  // The on-device model, which masks names, companies, addresses, IDs and the
  // like that are on no list (one way, as ‹PERSON›…). On unless "enabled":
  // false; while it cannot run, nothing is sent.
  model?: ModelConfig
  terms: Entry[]
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const literal = (s: string, wholeWord: boolean) =>
  new RegExp(wholeWord ? `(?<![\\p{L}\\p{N}])${escape(s)}(?![\\p{L}\\p{N}])` : escape(s), 'giu')

// Problems with the list, by row number only: a message never quotes a name.
export const validate = (config: unknown): string[] => {
  const c = config as Partial<Config> | null
  if (!c || typeof c !== 'object' || !Array.isArray(c.terms)) return ['the list has no "terms" rows']
  const problems: string[] = []
  const strings = (v: unknown) => Array.isArray(v) && v.every(s => typeof s === 'string')
  if (c.blockedFolders !== undefined && !strings(c.blockedFolders)) problems.push('the list\'s "blockedFolders" must be a list of folder paths')
  if (c.keep !== undefined && !strings(c.keep)) problems.push('the list\'s "keep" must be a list of values')
  if (c.keepOnDisk !== undefined && !strings(c.keepOnDisk)) problems.push('the list\'s "keepOnDisk" must be a list of folder paths')
  if (c.maskOnDiskIn !== undefined && !strings(c.maskOnDiskIn)) problems.push('the list\'s "maskOnDiskIn" must be a list of folder paths')
  if (c.keepAsIs !== undefined && !strings(c.keepAsIs)) problems.push('the list\'s "keepAsIs" must be a list of placeholders')
  if (c.detect !== undefined && (typeof c.detect !== 'object' || c.detect === null)) problems.push('the list\'s "detect" must be an object of true/false switches')
  problems.push(...validateModel(c.model))
  const realTo = new Map<string, string>()
  c.terms.forEach((t, i) => {
    const row = `row ${i + 1}`
    if (!t || typeof t !== 'object') return void problems.push(`${row} is not an entry`)
    if (typeof t.placeholder !== 'string') problems.push(`${row}: give a placeholder, or "" to remove the name`)
    const hasReal = typeof t.real === 'string' && t.real.trim() !== ''
    const hasPattern = typeof t.pattern === 'string' && t.pattern !== ''
    if (hasReal === hasPattern) problems.push(`${row}: give either "real" or "pattern"`)
    if (hasPattern) {
      try {
        new RegExp(t.pattern as string, 'gu')
      } catch {
        problems.push(`${row}: the pattern is not a valid regular expression`)
      }
    }
    if (t.onlyWith !== undefined && (!strings(t.onlyWith) || t.onlyWith.length === 0 || t.onlyWith.some(w => w.trim() === ''))) {
      problems.push(`${row}: "onlyWith" must be a list of names`)
    }
    if (hasReal) {
      const key = (t.real as string).toLowerCase()
      const before = realTo.get(key)
      if (before !== undefined && before !== t.placeholder) problems.push(`${row}: this name already has a different placeholder`)
      realTo.set(key, t.placeholder as string)
    }
  })
  if (problems.length > 0) return problems
  // A placeholder that contains a name would be masked again and never return.
  const wholeDefault = c.wholeWord ?? true
  c.terms.forEach((t, i) => {
    for (const other of c.terms ?? []) {
      if (!other.real) continue
      if (literal(other.real, other.wholeWord ?? wholeDefault).test(t.placeholder)) {
        problems.push(`row ${i + 1}: the placeholder contains a name from the list`)
        break
      }
    }
  })
  return problems
}

// `when`: the rule applies only to a text in which one of these is found.
type Rule = { re: RegExp; placeholder: string; when?: RegExp[] }

// How a name removed altogether (a blank placeholder) is shown on your screen.
export const REMOVED = '(removed)'

// Placeholders that are a real word in their own right. Several names may be
// masked to one, but it is never turned back into any of them: SAP stays SAP.
// Compared ignoring case and surrounding spaces, so "Sap" or "SAP " counts too;
// the list's "keepAsIs" adds more (e.g. ["BTP"]).
export const KEEP_AS_IS: ReadonlySet<string> = new Set(['SAP'])
const keyOf = (s: string) => s.trim().toUpperCase()

export class Masker {
  private readonly rules: Rule[] = []
  private readonly back = new Map<string, string>()
  private readonly shown = new Map<string, string>()
  private readonly known: RegExp | null
  private readonly detector: Detector
  private readonly removedNames: string[] = []
  // How many names the last mask() call removed altogether.
  removed = 0

  constructor(config: Config) {
    this.detector = new Detector(config.detect, [...DEFAULT_KEEP, ...(config.keep ?? [])])
    const wholeDefault = config.wholeWord ?? true
    const keepAsIs = new Set([...KEEP_AS_IS, ...(config.keepAsIs ?? [])].map(keyOf))
    const literals: (Rule & { length: number })[] = []
    const patterns: Rule[] = []
    const companions = (t: Entry) => (t.onlyWith ? t.onlyWith.map(w => this.companion(config, w)) : undefined)
    for (const t of config.terms) {
      if (t.pattern) {
        patterns.push({ re: new RegExp(t.pattern, 'gu'), placeholder: t.placeholder, when: companions(t) })
        continue
      }
      if (!t.real) continue
      const rule = { re: literal(t.real, t.wholeWord ?? wholeDefault), placeholder: t.placeholder, length: t.real.length, when: companions(t) }
      literals.push(rule)
      if (t.placeholder === '') {
        this.removedNames.push(t.real)
        continue
      }
      if (keepAsIs.has(keyOf(t.placeholder))) continue
      if (!this.shown.has(t.placeholder)) this.shown.set(t.placeholder, t.real)
      if (t.toFiles !== false && !this.back.has(t.placeholder)) this.back.set(t.placeholder, t.real)
    }
    // Longest first, so "Acme Bank" wins over "Acme".
    literals.sort((a, b) => b.length - a.length)
    this.rules.push(...literals.map(({ re, placeholder, when }) => ({ re, placeholder, when })), ...patterns)

    const all = [...new Set(config.terms.map(t => t.placeholder).filter(p => p !== ''))].sort((a, b) => b.length - a.length)
    this.known = all.length ? new RegExp(`(?<![A-Za-z0-9_])(?:${all.map(escape).join('|')})(?![A-Za-z0-9_])`, 'g') : null
  }

  // What counts as `w` being present: every spelling that shares its
  // placeholder, and the placeholder itself, or else the text of `w` as given.
  private companion(config: Config, w: string): RegExp {
    const wholeDefault = config.wholeWord ?? true
    const group =
      config.terms.find(t => t.placeholder !== '' && t.placeholder === w)?.placeholder ??
      config.terms.find(t => t.real && t.real.toLowerCase() === w.toLowerCase())?.placeholder
    const forms =
      group === undefined
        ? [literal(w, wholeDefault).source]
        : [
            ...config.terms.filter(t => t.real && t.placeholder === group).map(t => literal(t.real as string, t.wholeWord ?? wholeDefault).source),
            ...(group !== '' ? [`(?<![A-Za-z0-9_])${escape(group)}(?![A-Za-z0-9_])`] : []),
          ]
    return new RegExp(forms.join('|'), 'iu')
  }

  private applies(rule: Rule, text: string) {
    return !rule.when || rule.when.some(re => re.test(text))
  }

  get termCount() {
    return this.rules.length
  }

  get detectorCount() {
    return this.detector.count
  }

  // Apply `fn` only to the stretches of `text` that are not already
  // placeholders, so a name like "Client" never eats into CLIENT_3.
  private outside(text: string, fn: (part: string) => string) {
    if (!this.known) return fn(text)
    let out = ''
    let last = 0
    for (const m of text.matchAll(this.known)) {
      out += fn(text.slice(last, m.index)) + m[0]
      last = (m.index ?? 0) + m[0].length
    }
    return out + fn(text.slice(last))
  }

  mask(text: string): string {
    if (!text) return text
    return this.outside(this.maskList(text), part => this.detector.mask(part))
  }

  // Your list only, without the detectors: for what the model itself writes
  // into a local file or command, where a detector's label would only be
  // refused by the label guard (a digit run read as a phone number).
  maskList(text: string): string {
    if (!text) return text
    let out = text
    this.removed = 0
    const rules = this.rules.filter(rule => this.applies(rule, text))
    for (const rule of rules) {
      out = this.outside(out, part =>
        part.replace(rule.re, () => {
          if (rule.placeholder === '') this.removed++
          return rule.placeholder
        }),
      )
    }
    return out
  }

  restore(text: string): string {
    if (!text || !this.known) return text
    return text.replace(this.known, ph => this.back.get(ph) ?? ph)
  }

  // Where a text already carries a placeholder or a label: ranges the model
  // never masks again.
  marked(text: string): [number, number][] {
    const out: [number, number][] = []
    if (this.known) for (const m of text.matchAll(this.known)) out.push([m.index ?? 0, (m.index ?? 0) + m[0].length])
    for (const m of text.matchAll(/‹[A-Z_]+›/g)) out.push([m.index ?? 0, (m.index ?? 0) + m[0].length])
    return out
  }

  // How many placeholders and labels a text carries, to count what was masked.
  marks(text: string): number {
    return (this.known ? (text.match(this.known)?.length ?? 0) : 0) + (text.match(/‹[A-Z_]+›/g)?.length ?? 0)
  }

  // Each placeholder and label a text carries, with how often.
  markCounts(text: string): Map<string, number> {
    const counts = new Map<string, number>()
    const all = [...(this.known ? text.match(this.known) ?? [] : []), ...(text.match(/‹[A-Z_]+›/g) ?? [])]
    for (const m of all) counts.set(m, (counts.get(m) ?? 0) + 1)
    return counts
  }

  // For your screen only: the real names put back, marked so you can see where
  // masking happened. In markdown a name outside code is drawn bold; inside code
  // it is left plain, so code stays as written. Labels stay as they are.
  display(text: string, markdown: boolean): string {
    if (!text || !this.known) return text
    const swap = (s: string, plain: boolean) =>
      s.replace(this.known as RegExp, ph => {
        const real = this.shown.get(ph)
        if (real === undefined) return ph
        return plain ? real : markdown ? `**${real}**🔒` : `${real}🔒`
      })
    if (!markdown) return swap(text, false)
    return text
      .split(/(```[\s\S]*?```|`[^`\n]*`)/)
      .map((part, i) => swap(part, i % 2 === 1))
      .join('')
  }

  // Placeholders of any name still present in clear text.
  // Given the conversation piece by piece, an "onlyWith" row is judged within
  // each piece, the same way it was masked.
  leaks(texts: string | string[]): string[] {
    const found = new Set<string>()
    for (const text of Array.isArray(texts) ? texts : [texts]) this.leaksIn(text, found)
    return [...found]
  }

  private leaksIn(text: string, found: Set<string>) {
    for (const rule of this.rules) {
      if (!this.applies(rule, text)) continue
      this.outside(text, part => {
        rule.re.lastIndex = 0
        if (rule.re.test(part)) found.add(rule.placeholder || REMOVED)
        rule.re.lastIndex = 0
        return part
      })
    }
    this.outside(text, part => {
      for (const l of this.detector.leaks(part)) found.add(l)
      return part
    })
    return [...found]
  }

  // Placeholder and the name it turns back into, for the on-screen legend.
  legend(): [string, string][] {
    return [...this.shown.entries(), ...this.removedNames.map((real): [string, string] => [REMOVED, real])]
  }
}

// Whether a tool call names the folder that holds your list. The list stays
// out of Claude's reach; anything that slips past this still comes back masked.
export const LIST_FOLDER = /\.claude\/client-mask(?![\w.-])|client-mask\/(?:terms|vault)\b/i

export const namesList = (args: unknown, home: string): boolean => {
  let hit = false
  mapStrings(args, s => {
    if (LIST_FOLDER.test(s) || (home !== '' && s.includes(`${home}/.claude/client-mask`))) hit = true
    return s
  })
  return hit
}

// Whether a tool call names one of your blocked folders, written in full or
// from your home folder (~/ or $HOME/).
export const namesBlockedFolder = (args: unknown, home: string, folders: readonly string[]): boolean => {
  const forms = folders.flatMap(f => {
    const full = (f.startsWith('~/') ? `${home}/${f.slice(2)}` : f).replace(/\/+$/, '')
    if (!full) return []
    const short = home !== '' && full.startsWith(`${home}/`) ? full.slice(home.length + 1) : null
    return short ? [full, `~/${short}`, `$HOME/${short}`, `\${HOME}/${short}`] : [full]
  })
  let hit = false
  mapStrings(args, s => {
    if (forms.some(f => s.includes(f))) hit = true
    return s
  })
  return hit
}

// Whether a tool call would write a masked label (‹EMAIL›, ‹SECRET›…) somewhere:
// labels never turn back, so writing one would overwrite the real value.
export const writesLabel = (args: unknown): boolean => {
  let hit = false
  mapStrings(args, s => {
    if (LABEL.test(s)) hit = true
    return s
  })
  return hit
}

export const mapStrings = (value: unknown, fn: (s: string) => string): unknown => {
  if (typeof value === 'string') return fn(value)
  if (Array.isArray(value)) return value.map(v => mapStrings(v, fn))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)]))
  }
  return value
}

type Block = { type: string; [field: string]: unknown }

// Rewrites the text a content block carries. Thinking blocks are signed by the
// API and images carry no searchable text, so both pass unchanged.
export const maskBlock = (b: Block, mask: (s: string) => string): Block => {
  switch (b.type) {
    case 'text':
      return typeof b.text === 'string' ? { ...b, text: mask(b.text) } : b
    case 'tool_use':
      return { ...b, input: mapStrings(b.input, mask) }
    case 'tool_result':
      if (typeof b.content === 'string') return { ...b, content: mask(b.content) }
      if (Array.isArray(b.content)) return { ...b, content: (b.content as Block[]).map(c => maskBlock(c, mask)) }
      return b
    case 'document': {
      const src = b.source as { type?: string; data?: unknown } | undefined
      return src?.type === 'text' && typeof src.data === 'string' ? { ...b, source: { ...src, data: mask(src.data) } } : b
    }
    default:
      return b
  }
}

export const maskContent = (content: unknown, mask: (s: string) => string): unknown => {
  if (typeof content === 'string') return mask(content)
  if (Array.isArray(content)) return (content as Block[]).map(b => maskBlock(b, mask))
  return content
}

// The same walks, for a mask that has to wait (the on-device model). Strings
// are masked one after another, never all at once.
export const mapStringsAsync = async (value: unknown, fn: (s: string) => Promise<string>): Promise<unknown> => {
  if (typeof value === 'string') return fn(value)
  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const v of value) out.push(await mapStringsAsync(v, fn))
    return out
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = await mapStringsAsync(v, fn)
    return out
  }
  return value
}

export const maskBlockAsync = async (b: Block, mask: (s: string) => Promise<string>): Promise<Block> => {
  switch (b.type) {
    case 'text':
      return typeof b.text === 'string' ? { ...b, text: await mask(b.text) } : b
    case 'tool_use':
      return { ...b, input: await mapStringsAsync(b.input, mask) }
    case 'tool_result': {
      if (typeof b.content === 'string') return { ...b, content: await mask(b.content) }
      if (!Array.isArray(b.content)) return b
      const out: Block[] = []
      for (const c of b.content as Block[]) out.push(await maskBlockAsync(c, mask))
      return { ...b, content: out }
    }
    case 'document': {
      const src = b.source as { type?: string; data?: unknown } | undefined
      return src?.type === 'text' && typeof src.data === 'string' ? { ...b, source: { ...src, data: await mask(src.data) } } : b
    }
    default:
      return b
  }
}

export const maskContentAsync = async (content: unknown, mask: (s: string) => Promise<string>): Promise<unknown> => {
  if (typeof content === 'string') return mask(content)
  if (!Array.isArray(content)) return content
  const out: Block[] = []
  for (const b of content as Block[]) out.push(await maskBlockAsync(b, mask))
  return out
}

// maskArgsJson for a mask that has to wait.
export const maskArgsJsonAsync = async (json: string, mask: (s: string) => Promise<string>): Promise<string> => {
  if (json.trim() === '') return json
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return mask(json)
  }
  let changed = false
  const out = await mapStringsAsync(parsed, async s => {
    const m = await mask(s)
    if (m !== s) changed = true
    return m
  })
  return changed ? JSON.stringify(out) : json
}

// A tool call's arguments as the model streams them, JSON text: masked value by
// value when it parses (so the JSON stays valid), else as plain text.
// Answers the JSON text exactly as given unless a string in it changed. The
// API streams tool arguments with its own spacing and escapes; re-serialising
// them, even to an equal value, makes the engine treat the call as rewritten
// by a mod, and auto mode then refuses every tool call in that response.
export const maskArgsJson = (json: string, mask: (s: string) => string): string => {
  if (json.trim() === '') return json
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return mask(json)
  }
  let changed = false
  const out = mapStrings(parsed, s => {
    const m = mask(s)
    if (m !== s) changed = true
    return m
  })
  return changed ? JSON.stringify(out) : json
}

// The text of a conversation the guard scans: everything but signed thinking,
// binary media and the model's own messages (its replies and tool calls).
// What the model wrote is its output: whatever it carries came from the model,
// so sending it back tells the model nothing new. The engine also keeps those
// rows as the model wrote them (a stored row cannot be rewritten), so scanning
// them would stop every later request of the conversation for good: a reply
// that greets the owner by name, or the on-device model reading code or sizes
// in a long reply as personal data, did exactly that. Running the model over
// long replies also spent the check's time, so the rest went unscanned.
// One piece per message text, tool input value, tool output or document, so
// each is judged on its own, as it was masked.
export type ScanPart = { text: string; msg: number; role: string; kind: string }
export const scannable = (messages: { role?: unknown; content: unknown }[]): string[] => scannableParts(messages).map(p => p.text)
// The same pieces with where each came from, for the note on a stopped request:
// message position, role and block kind, never the text.
export const scannableParts = (messages: { role?: unknown; content: unknown }[], first = 0): ScanPart[] => {
  const parts: ScanPart[] = []
  let msg = 0
  let role = ''
  let kind = 'text'
  const push = (text: string) => parts.push({ text, msg, role, kind })
  const walk = (b: unknown) => {
    if (typeof b === 'string') return void push(b)
    if (!b || typeof b !== 'object') return
    const block = b as Block
    if (block.type === 'thinking' || block.type === 'redacted_thinking' || block.type === 'image') return
    if (block.type === 'document') {
      const src = block.source as { type?: string; data?: unknown } | undefined
      kind = 'document'
      if (src?.type === 'text' && typeof src.data === 'string') push(src.data)
      return
    }
    if (block.type === 'tool_use' || block.type === 'server_tool_use') return
    if (block.type !== 'tool_result') kind = String(block.type ?? 'text')
    if (typeof block.text === 'string') push(block.text)
    if (block.type === 'tool_result') {
      kind = 'tool_result'
      if (typeof block.content === 'string') push(block.content)
      else if (Array.isArray(block.content)) block.content.forEach(walk)
    }
  }
  messages.forEach((m, i) => {
    if (m.role === 'assistant') return
    msg = first + i
    role = String(m.role ?? '')
    kind = 'text'
    Array.isArray(m.content) ? m.content.forEach(walk) : walk(m.content)
  })
  return parts
}

export const toolMatches = (tool: string, patterns: string[]) =>
  patterns.some(p => (p.endsWith('*') ? tool.startsWith(p.slice(0, -1)) : tool === p))

export const BINARY_FILE = /\.(pdf|png|jpe?g|gif|webp|heic|bmp|tiff?)$/i

// The words of a shell command, quotes and escapes resolved, with each
// separator (; & | < > ( ) and a newline) as a word of its own. Good enough to
// find the files a command names; it does not expand variables or globs.
export const shellWords = (command: string): string[] => {
  const words: string[] = []
  let cur = ''
  let has = false
  let quote: '"' | "'" | null = null
  const end = () => {
    if (has) words.push(cur)
    cur = ''
    has = false
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i] as string
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < command.length) cur += command[++i]
      else cur += c
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      has = true
    } else if (c === '\\' && i + 1 < command.length) {
      cur += command[++i]
      has = true
    } else if (/\s/.test(c)) {
      end()
      if (c === '\n') words.push(';')
    } else if (';&|<>()'.includes(c)) {
      end()
      words.push(c)
    } else {
      cur += c
      has = true
    }
  }
  end()
  return words
}

const SEPARATORS = new Set([';', '&', '|', '<', '>', '(', ')'])

// Absolute paths of what a shell command names that could be a file: each word
// that is not an option, a separator, a variable or a glob, resolved against
// the folder the command starts in, following any "cd" in it. Capped at 50.
export const commandPaths = (command: string, cwd: string, home: string): string[] => {
  const out: string[] = []
  let base = cwd
  const resolve = (w: string) => {
    const p = w === '~' ? home : w.startsWith('~/') ? `${home}${w.slice(1)}` : w
    return p.startsWith('/') ? p : `${base}/${p}`
  }
  const words = shellWords(command)
  for (let i = 0; i < words.length && out.length < 50; i++) {
    const w = words[i] as string
    if (w === '' || SEPARATORS.has(w) || w.startsWith('-') || /[$`*?[\]{}]/.test(w)) continue
    if (w === 'cd') {
      const dir = words[i + 1]
      if (dir !== undefined && !SEPARATORS.has(dir) && !/[$`]/.test(dir)) base = resolve(dir).replace(/\/+$/, '') || '/'
      i++
      continue
    }
    if (w.includes('=') && !w.includes('/')) continue
    const p = resolve(w)
    if (!out.includes(p)) out.push(p)
  }
  return out
}

// Whether a path sits inside one of the folders ("~/" allowed) given.
export const insideAny = (path: string, folders: string[], home: string): boolean => {
  // macOS folders ignore case ("review" and "Review" are one folder), so do we.
  const p = path.toLowerCase()
  return folders.some(f => {
    const d = (f.startsWith('~/') ? `${home}${f.slice(1)}` : f).replace(/\/+$/, '').toLowerCase()
    return d !== '' && (p === d || p.startsWith(`${d}/`))
  })
}

// Whether a file may be rewritten on disk: inside "maskOnDiskIn" when that is
// set, and never inside "keepOnDisk".
export const onDiskAllowed = (path: string, config: Pick<Config, 'maskOnDiskIn' | 'keepOnDisk'>, home: string): boolean =>
  (config.maskOnDiskIn === undefined || insideAny(path, config.maskOnDiskIn, home)) && !insideAny(path, config.keepOnDisk ?? [], home)

