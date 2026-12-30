// Pure text logic: language detection, fenced-code handling, chunking and
// glossary matching. No `$`, so it is easy to test. The only structure this
// file recognises is markdown's own fence syntax: what is code and what is
// prose inside a line is left to the translating model.

/** A letter from a script other than Latin (Han, Kana, Hangul, Cyrillic, ...). */
const NON_LATIN_LETTER = /(?![\p{Script=Latin}])\p{L}/u
const NON_LATIN_LETTER_G = /(?![\p{Script=Latin}])\p{L}/gu
const LETTER_G = /\p{L}/gu

/** True when the text holds any letter outside the Latin script. */
export function hasForeignLetters(text: string): boolean {
  return NON_LATIN_LETTER.test(text)
}

/** Share of letters that are non-Latin, 0..1 (0 for text with no letters). */
export function foreignRatio(text: string): number {
  const letters = text.match(LETTER_G)?.length ?? 0
  if (letters === 0) return 0
  return (text.match(NON_LATIN_LETTER_G)?.length ?? 0) / letters
}

/**
 * Whether a prompt the person typed should be translated to English before it
 * is sent: it holds a non-Latin letter and is not a shell-mode or slash line.
 */
export function promptNeedsTranslation(text: string): boolean {
  const head = text.trimStart()
  if (head.startsWith('!')) return false
  if (/^\/[\w:.-]+(?=\s|$)/.test(head)) return false
  return hasForeignLetters(text)
}

// ---------------------------------------------------------------------------
// Literal text that must survive translation

const MARKER_G = /\[(?:Image|Pasted text|File|Screenshot)[^\]\n]*\]/g
const QUOTED_G = /"[^"\n]*"|(?<!\w)'[^'\n]*'(?!\w)/g
const PATH_START = /^(?:\/|~\/|\.\.?\/|[A-Za-z]:[\\/])/
const ENDS_IN_EXT = /[\\/][^\\/]*\.[A-Za-z0-9]{1,5}$/
const QUOTED_MENTION_G = /@"[^"\n]*"/g
const EXT_IN_SEGMENT = /^.*?\.[A-Za-z0-9]{1,5}(?![A-Za-z0-9])/
const TOKEN_END = new Set('\'"`，。；！？、（）「」『』“”‘’《》【】')

type LiteralKind = 'marker' | 'code' | 'quoted-path' | 'mention' | 'url' | 'path'
type LiteralToken = {
  kind: LiteralKind
  /** The literal required in the translation; URLs, mentions and paths may be trimmed. */
  text: string
  /** The token as it appeared, after dropping trailing sentence punctuation. */
  raw: string
  start: number
  end: number
}

function regexTokens(text: string, re: RegExp, kind: LiteralKind): LiteralToken[] {
  const out: LiteralToken[] = []
  re.lastIndex = 0
  for (;;) {
    const m = re.exec(text)
    if (!m) break
    out.push({ kind, text: m[0], raw: m[0], start: m.index, end: m.index + m[0].length })
    if (m[0] === '') re.lastIndex++
  }
  return out
}

/** Inline code spans, backticks included; a run of N backticks closes only on N. */
function codeTokens(text: string): LiteralToken[] {
  const out: LiteralToken[] = []
  let i = 0
  while (i < text.length) {
    const start = text.indexOf('`', i)
    if (start < 0) break
    let openEnd = start
    while (text[openEnd] === '`') openEnd++
    const ticks = text.slice(start, openEnd)
    const close = text.indexOf(ticks, openEnd)
    if (close < 0) {
      i = openEnd
      continue
    }
    if (close > openEnd) {
      const end = close + ticks.length
      const raw = text.slice(start, end)
      out.push({ kind: 'code', text: raw, raw, start, end })
    }
    i = close + ticks.length
  }
  return out
}

function isTokenEnd(ch: string): boolean {
  return /\s/.test(ch) || TOKEN_END.has(ch)
}

/** Reads a whitespace-delimited token; an escaped space stays inside it. */
function readBareToken(text: string, start: number, max = Infinity): { raw: string; end: number; scanEnd: number } {
  let end = start
  while (end < text.length && end - start < max) {
    if (text[end] === '\\' && text[end + 1] === ' ') {
      end += 2
      continue
    }
    if (isTokenEnd(text[end]!)) break
    end++
  }
  const raw = text.slice(start, end).replace(/[.,;:!?)]+$/, '')
  return { raw, end: start + raw.length, scanEnd: Math.max(end, start + 1) }
}

/** Trims Chinese/Japanese/Korean prose that often follows a path without a space. */
function trimTail(token: string): string {
  const slash = Math.max(token.lastIndexOf('/'), token.lastIndexOf('\\'))
  const at = slash + 1
  const tail = token.slice(at)
  if (!NON_LATIN_LETTER.test(tail)) return token
  const ext = tail.match(EXT_IN_SEGMENT)?.[0]
  if (ext) return token.slice(0, at) + ext
  const foreign = NON_LATIN_LETTER.exec(tail)
  return token.slice(0, at) + (foreign?.index === undefined ? tail : tail.slice(0, foreign.index))
}

/**
 * The most that likely belongs to the token: /tmp/报表 and ?q=翻译 whole, but only
 * /a/b of /a/b看看, where the Chinese runs on from a Latin name.
 */
function likelyWhole(token: LiteralToken): string {
  return /[A-Za-z0-9]$/.test(token.text) ? token.text : token.raw
}

function bareLiteral(text: string, start: number, kind: LiteralKind, max?: number): (LiteralToken & { scanEnd: number }) | null {
  const found = readBareToken(text, start, max)
  if (!found.raw) return null
  return { kind, text: trimTail(found.raw), raw: found.raw, start, end: found.end, scanEnd: found.scanEnd }
}

function mentionAt(text: string, i: number): boolean {
  if (text[i] !== '@') return false
  const prev = i === 0 ? '' : text[i - 1]!
  return !/[\w@]/.test(prev)
}

function explicitPathStart(text: string, i: number): boolean {
  if (!(text[i] === '/' || text.startsWith('~/', i) || text.startsWith('./', i) || text.startsWith('../', i))) return false
  // In runs like 和/或 the slash is prose, not the start of an absolute path.
  const prev = i === 0 ? '' : text[i - 1]!
  return !/[\p{L}\p{N}_/\\]/u.test(prev)
}

function drivePathStart(text: string, i: number): boolean {
  return /^[A-Za-z]:[\\/]/.test(text.slice(i, i + 3)) && !/\w/.test(text[i - 1] ?? '')
}

/** Paths in quotes, which may hold spaces. The literal is the text inside the quotes. */
function quotedPathTokens(text: string): LiteralToken[] {
  return regexTokens(text, QUOTED_G, 'quoted-path').flatMap(token => {
    const inner = token.raw.slice(1, -1)
    const isPath = PATH_START.test(inner)
      ? ENDS_IN_EXT.test(inner) || !/\s/.test(inner)
      : /^[\w.-]+[\\/]/.test(inner) && ENDS_IN_EXT.test(inner)
    return isPath ? [{ ...token, text: inner, raw: inner, start: token.start + 1, end: token.end - 1 }] : []
  })
}

function countsAsRelativePath(raw: string): boolean {
  if (!/^[\w.]/.test(raw)) return false
  if (!/[\w]\/[\w]/.test(raw)) return false
  const tail = raw.slice(raw.lastIndexOf('/') + 1)
  return raw.endsWith('/') || EXT_IN_SEGMENT.test(tail)
}

function genericLiteralAt(text: string, i: number): (LiteralToken & { scanEnd: number }) | null {
  if (text.startsWith('http://', i) || text.startsWith('https://', i)) return bareLiteral(text, i, 'url')
  if (mentionAt(text, i)) {
    const token = bareLiteral(text, i, 'mention')
    return token && token.raw.length > 1 ? token : null
  }
  if (explicitPathStart(text, i) || drivePathStart(text, i)) {
    const token = bareLiteral(text, i, 'path')
    return token && token.raw !== '/' ? token : null
  }
  const prev = i === 0 ? '' : text[i - 1]!
  if (/^[\w.]/.test(text[i] ?? '') && !/[\w.]/.test(prev)) {
    // Tried at every word, so look only a bounded way ahead: long runs without spaces stay fast.
    if (!/\w\/\w/.test(text.slice(i, i + 300))) return null
    const token = bareLiteral(text, i, 'path', 300)
    if (token && countsAsRelativePath(token.raw)) return token
  }
  return null
}

/** The scanner's unambiguous spans win, so a path inside one is not required twice. */
function specialTokens(text: string): LiteralToken[] {
  const all = [
    ...regexTokens(text, MARKER_G, 'marker'),
    ...quotedPathTokens(text),
    ...regexTokens(text, QUOTED_MENTION_G, 'mention').filter(token => mentionAt(text, token.start)),
    ...codeTokens(text),
  ].sort((a, b) => a.start - b.start || b.end - a.end)
  const out: LiteralToken[] = []
  let coveredTo = -1
  for (const token of all) {
    if (token.start < coveredTo) continue
    out.push(token)
    coveredTo = token.end
  }
  return out
}

/** Finds literal tokens in one prose part. */
function scanLiterals(text: string): LiteralToken[] {
  const specials = specialTokens(text)
  const generic: LiteralToken[] = []
  let i = 0
  let cover = 0
  while (i < text.length) {
    while (cover < specials.length && specials[cover]!.end <= i) cover++
    if (cover < specials.length && specials[cover]!.start <= i) {
      i = specials[cover]!.end
      continue
    }
    const token = genericLiteralAt(text, i)
    if (token) {
      const { scanEnd, ...literal } = token
      generic.push(literal)
      i = scanEnd
    } else {
      i++
    }
  }
  return [...specials, ...generic].sort((a, b) => a.start - b.start)
}

/** Finds literal tokens in the prose parts of markdown, never inside fences. */
function literalTokens(markdown: string): LiteralToken[] {
  const out: LiteralToken[] = []
  let offset = 0
  for (const part of splitFences(markdown)) {
    if (part.kind === 'prose') {
      for (const token of scanLiterals(part.text)) {
        out.push({ ...token, start: token.start + offset, end: token.end + offset })
      }
    }
    offset += part.text.length + 1
  }
  return out
}

/**
 * Tokens whose exact bytes the translation must keep, de-duplicated in order
 * of appearance. Fenced code is not scanned: it never goes to the translator.
 * A path or URL may run on into prose with no space between; by default only
 * its certain part is required, with `whole` all that likely belongs to it.
 */
export function requiredLiterals(text: string, whole = false): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of literalTokens(text)) {
    const literal = whole ? likelyWhole(token) : token.text
    if (!literal || seen.has(literal)) continue
    seen.add(literal)
    out.push(literal)
  }
  return out
}

/** Whether a text has non-Latin letters outside its paths, URLs, mentions, markers and inline code. */
export function hasForeignProse(text: string): boolean {
  let at = 0
  for (const token of literalTokens(text)) {
    if (hasForeignLetters(text.slice(at, token.start))) return true
    at = token.start + likelyWhole(token).length
  }
  return hasForeignLetters(text.slice(at))
}

type Span = { start: number; end: number }

// One pattern per quote style: scanned together, the apostrophes of "don't ... it's"
// would pair up and swallow the real quotes between them.
// The one-line patterns keep an unbalanced quote from breaking the lines after it.
const QUOTES = [
  /「[^「」]*」/g,
  /『[^『』]*』/g,
  /“[^“”]*”/g,
  /(?<!\w)‘[^‘’]*’(?!\w)/g,
  /"[^"\n]*"/g,
  /"[^"]*"/g,
  /(?<!\w)'[^'\n]*'(?!\w)/g,
  /`[^`\n]*`/g,
  /《[^《》\n]*》/g,
]

function addQuotedSpans(output: string, source: string, spans: Span[]) {
  for (const re of QUOTES) {
    for (const m of output.matchAll(re)) {
      if (source.includes(m[0].slice(1, -1))) spans.push({ start: m.index + 1, end: m.index + m[0].length - 1 })
    }
  }
}

/** Whether most letters of a word are in the source: the word, perhaps with a dictation typo corrected. */
function mostlyFrom(word: string, source: string): boolean {
  const letters = word.match(NON_LATIN_LETTER_G) ?? []
  return letters.filter(ch => source.includes(ch)).length * 3 >= letters.length * 2
}

/**
 * A source word kept with its English meaning right after it, such as 万 (ten
 * thousand), or an amount whose unit came from the conversation: 45万 (450k).
 */
function addGlossedSpans(output: string, source: string, spans: Span[]) {
  for (const m of output.matchAll(/([^\s()（）]{1,20}) ?[(（]([^()（）\n]+)[)）]/gu)) {
    if ((mostlyFrom(m[1]!, source) || /^[\d.,]+[万萬亿億]$/.test(m[1]!)) && !hasForeignLetters(m[2]!)) spans.push({ start: m.index, end: m.index + m[1]!.length })
  }
}

/** A name built with _, or with - around English letters or digits, such as TODO_待签 or _已核. */
function addIdentifierSpans(output: string, source: string, spans: Span[]) {
  for (const m of output.matchAll(/[\p{L}\p{N}_-]+/gu)) {
    if ((m[0].includes('_') || /-/.test(m[0]) && /[A-Za-z0-9]/.test(m[0])) && source.includes(m[0])) spans.push({ start: m.index, end: m.index + m[0].length })
  }
}

function addParenthesisedSpans(output: string, source: string, spans: Span[]) {
  const re = /\([^()\n]*\)|（[^（）\n]*）/g
  for (;;) {
    const m = re.exec(output)
    if (!m) break
    const inner = m[0].slice(1, -1)
    if (Array.from(inner).length <= 20 && source.includes(inner)) spans.push({ start: m.index + 1, end: m.index + m[0].length - 1 })
  }
}

/** File names such as 订单.xlsx, quoted or not. */
function addFileNameSpans(output: string, source: string, spans: Span[]) {
  for (const run of output.matchAll(/[^\s，。；、（）()「」“”"'`]+/gu)) {
    const ext = [...run[0].matchAll(/\.[A-Za-z0-9]{1,5}/g)].pop()
    if (!ext) continue
    const name = run[0].slice(0, ext.index + ext[0].length)
    if (source.includes(name)) spans.push({ start: run.index, end: run.index + name.length })
  }
}

/**
 * True when a translation still holds non-Latin letters outside verbatim
 * evidence: quoted text, names glossed in parentheses, markers, paths and
 * file names that were present in the source. Also true when such evidence is
 * all there is: the text came back quoted, not translated.
 */
export function untranslatedLetters(output: string, source: string): boolean {
  const spans: Span[] = []
  addQuotedSpans(output, source, spans)
  addParenthesisedSpans(output, source, spans)
  addIdentifierSpans(output, source, spans)
  addGlossedSpans(output, source, spans)

  for (const marker of regexTokens(output, MARKER_G, 'marker')) {
    const inner = marker.raw.slice(1, -1)
    if (source.includes(inner)) spans.push({ start: marker.start + 1, end: marker.end - 1 })
  }
  for (const token of literalTokens(output)) {
    if (source.includes(token.raw)) spans.push({ start: token.start, end: token.start + token.raw.length })
    else if (token.text && source.includes(token.text)) spans.push({ start: token.start, end: token.start + token.text.length })
  }

  addFileNameSpans(output, source, spans)

  if (!hasForeignLetters(output)) return false
  const chars = output.split('')
  for (const span of spans) chars.fill(' ', span.start, span.end)
  const rest = chars.join('')
  return hasForeignLetters(rest) || !/\p{L}/u.test(rest)
}

const COMMENT_RE =
  /\b(?:translation engine|as a translator|I(?:'m| am) (?:just |only )?a translat|(?:the|this) (?:text|phrase|message) (?:you(?:'ve| have)? (?:sent|shared|provided)|appears to|roughly translates|translates to)|(?:cannot|can't|unable to) (?:access|open|view) (?:external |the )?(?:URLs?|links?))/i
const PREAMBLE_RE =
  /^(?:(?:sure|certainly|of course|okay)[,!.:]?\s+)?(?:here(?:['’]s| is)\s+(?:the|your|an?)\s+(?:english\s+)?translation\b|(?:the\s+)?(?:english\s+)?translation\s*:)/i
const REFUSAL_RE =
  /^(?:(?:I(?:['’]m| am) )?sorry,?\s+(?:but\s+)?)?I(?:\s+can['’]t|\s+cannot|(?:['’]m| am) unable to)\s+(?:help|assist)(?:\s+you)?\s+with\s+(?:that|this)\b/i
/** Words that make "I can't help with that" a fair translation. */
const HELP_WORD_RE = /帮|幫|协助|協助|无能为力|無能為力|没办法|沒辦法|做不到|手伝|도와|도움|помо[гжщ]/i
const TRANSLATION_WORD_RE = /翻译|翻譯|번역|翻訳|перев[оеё]д|translat/i

/** True when the model talked about the text instead of translating it. */
export function looksLikeComment(output: string, source: string): boolean {
  const sourceChars = Array.from(source)
  const foreign = sourceChars.filter(ch => NON_LATIN_LETTER.test(ch)).length
  if (Array.from(output).length > 120 + 9 * foreign + 2 * (sourceChars.length - foreign)) return true
  if (REFUSAL_RE.test(output) && !HELP_WORD_RE.test(source)) return true
  return (COMMENT_RE.test(output) || PREAMBLE_RE.test(output)) && !TRANSLATION_WORD_RE.test(source)
}

/**
 * Whether a reply block should be translated for display: it has prose letters
 * outside code fences and is mostly not in the reader's script already.
 */
export function replyNeedsTranslation(text: string): boolean {
  const prose = splitFences(text)
    .filter(p => p.kind === 'prose')
    .map(p => p.text)
    .join('\n')
  if (!/\p{L}/u.test(prose)) return false
  return foreignRatio(prose) < 0.3
}

// ---------------------------------------------------------------------------
// Fenced code

export type Part = { kind: 'prose' | 'fence'; text: string }

const FENCE_MARK = /^\s{0,3}(`{3,}|~{3,})/

/**
 * Splits markdown into prose and fenced code blocks (opening line through
 * closing line), one part per fence. Joining every part's text with "\n" gives
 * back the input exactly. An unclosed fence runs to the end.
 */
export function splitFences(markdown: string): Part[] {
  const out: Part[] = []
  let fence: { char: string; length: number } | null = null
  const push = (kind: Part['kind'], line: string, fresh = false) => {
    const last = out[out.length - 1]
    if (last && last.kind === kind && !fresh) last.text += '\n' + line
    else out.push({ kind, text: line })
  }
  for (const line of markdown.split('\n')) {
    if (fence) {
      push('fence', line)
      const marker = line.match(FENCE_MARK)?.[1]
      if (marker && marker.charAt(0) === fence.char && marker.length >= fence.length && line.trim() === marker) {
        fence = null
      }
      continue
    }
    const opener = line.match(FENCE_MARK)?.[1]
    if (opener) {
      fence = { char: opener.charAt(0), length: opener.length }
      push('fence', line, true)
      continue
    }
    push('prose', line)
  }
  return out
}

/** A fence with its body removed: its opening line, then a closing marker. */
function skeleton(fence: string): string {
  const open = fence.split('\n')[0] ?? ''
  const marker = open.match(FENCE_MARK)?.[1] ?? '```'
  return `${open}\n${marker}`
}

const SKELETON_G = /^[ ]{0,3}(`{3,}|~{3,})[^\n]*\n[ ]{0,3}\1[ \t]*$/gm

export type Hollowed = { text: string; fences: string[] }

/**
 * Empties each fenced block, keeping an empty fence where it stood, so code
 * never goes to the translator while the model still sees its place.
 */
export function hollow(markdown: string): Hollowed {
  const fences: string[] = []
  const text = splitFences(markdown)
    .map(p => {
      if (p.kind === 'prose') return p.text
      fences.push(p.text)
      return skeleton(p.text)
    })
    .join('\n')
  return { text, fences }
}

export class FenceError extends Error {}

/**
 * Puts the code back into the empty fences of a translation, in order. Throws
 * when the translation does not hold exactly as many empty fences.
 */
export function refill(translated: string, fences: readonly string[]): string {
  const found = translated.match(SKELETON_G)?.length ?? 0
  if (found !== fences.length) {
    throw new FenceError(`expected ${fences.length} code blocks back, got ${found}`)
  }
  let i = 0
  return translated.replace(SKELETON_G, () => fences[i++] ?? '')
}

// ---------------------------------------------------------------------------
// Chunking long replies

/**
 * Splits markdown into chunks of about `max` characters at most, cutting only
 * after a blank line outside code fences. A single paragraph or fence longer
 * than `max` stays whole. Joining the chunks with "\n" gives back the input.
 */
export function chunk(markdown: string, max: number): string[] {
  if (markdown.length <= max) return [markdown]
  const units: string[] = [] // runs of lines that stay together
  for (const part of splitFences(markdown)) {
    if (part.kind === 'fence') {
      units.push(part.text)
      continue
    }
    let current: string[] = []
    for (const line of part.text.split('\n')) {
      current.push(line)
      if (line.trim() === '') {
        units.push(current.join('\n'))
        current = []
      }
    }
    if (current.length > 0) units.push(current.join('\n'))
  }
  const chunks: string[] = []
  let current: string | null = null
  for (const unit of units) {
    if (current !== null && current.length + 1 + unit.length > max) {
      chunks.push(current)
      current = unit
    } else {
      current = current === null ? unit : current + '\n' + unit
    }
  }
  if (current !== null) chunks.push(current)
  return chunks
}

// ---------------------------------------------------------------------------
// Glossary

/** source term -> target term, as written in glossary.json. */
export type Glossary = Readonly<Record<string, string>>

/** Parses glossary.json text; anything but an object of strings is refused. */
export function parseGlossary(json: string): Glossary {
  const value: unknown = JSON.parse(json)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('glossary.json must be an object of "term": "translation"')
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== 'string') throw new Error(`glossary entry "${k}" is not a string`)
    out[k] = v
  }
  return out
}

/**
 * The glossary lines that matter for this text, as "a => b". `reverse` reads
 * the glossary the other way (for replies: English term -> the person's).
 */
export function glossaryHints(glossary: Glossary, text: string, reverse = false): string[] {
  const hints: string[] = []
  const lower = text.toLowerCase()
  for (const [from, to] of Object.entries(glossary)) {
    const [src, dst] = reverse ? [to, from] : [from, to]
    if (src && lower.includes(src.toLowerCase())) hints.push(`${src} => ${dst}`)
  }
  return hints
}
