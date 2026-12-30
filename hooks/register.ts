// cc-translate: your prompt goes to Claude in English; Claude's replies are
// shown in your language. Display only: the transcript keeps English.

import type { EngineInterface, PromptOrigin, Register } from 'claude-code'

import { foreignRatio, parseGlossary, promptNeedsTranslation, replyNeedsTranslation, type Glossary } from './text'
import { messages } from './i18n'
import { bestModel, translatePrompt, translateReply, type ContextTurn, type Deps, type TranslatorConfig } from './translator'

type $ = EngineInterface

const PROMPT_TIMEOUT_MS = 20_000
const REPLY_TIMEOUT_MS = 60_000
/** How long a reply block must stay unchanged before it is translated. */
const SETTLE_MS = 1200
const CACHE_LIMIT = 300
/** How long the draft must stay unchanged before it is translated ahead of Enter. */
const DRAFT_PAUSE_MS = 300
/** Requests cannot be cancelled, so a person who types on must not pile them up. */
const DRAFTS_IN_FLIGHT = 3
const DRAFTS_KEPT = 5

// Module state: reset on a reload, which only costs re-translation.
// Defaults live in plugin.json's userConfig; these hold what it handed over.
let baseUrl = ''
let model = ''
let qualityModel = ''
let lang = 'Simplified Chinese'
let optionKey = ''
let extraBody: Record<string, unknown> = {}
let extraBodyError = ''
let optionContext = true
let optionAhead = false
let enabled = true
let glossary: Glossary = {}

// Reply translations, keyed by the block's English text (cleared when the language changes).
const done = new Map<string, string>()
/** Blocks that stayed in English, and why; cleared by /translate on|retry|reload. */
const failed = new Map<string, string>()
const inFlight = new Set<string>()
// Still-changing blocks of each message, with their settle timers. A message
// may draw several blocks; a block that streams grows, so its new text starts
// with its old one, which is how a block is told from its siblings.
type Settling = { text: string; timer: { cancel: () => void } }
const settling = new Map<string, Settling[]>()
// Drafts translated ahead of Enter, by text and conversation: a draft that was
// edited since, or that the conversation moved past, is never used.
type Draft = { english?: string; pending: Promise<string> }
const drafts = new Map<string, Draft>()
let draftsInFlight = 0
let draftTimer: { cancel: () => void } | undefined
// Whether the saved on/off state has been read since this copy of the module loaded.
let restored = false

/** The person's own words: typed at the prompt, or a plugin's prompt sent as theirs. */
function isPersons(origin: PromptOrigin | undefined): boolean {
  if (!origin) return true // unstamped: err toward translating
  return origin.kind === 'composer' || (origin.kind === 'plugin' && 'asUser' in origin && origin.asUser === true)
}

function remember(en: string, zh: string) {
  done.set(en, zh)
  if (done.size > CACHE_LIMIT) done.delete(done.keys().next().value!)
}

function deps($: $): Deps {
  return {
    post: (url, init) => $.http.fetch(url, init),
    delay: (ms, signal) => $.clock.sleep(ms, { signal }),
  }
}

async function config($: $, timeoutMs: number): Promise<TranslatorConfig> {
  return {
    baseUrl,
    model,
    qualityModel,
    lang,
    glossary,
    timeoutMs,
    extraBody,
    apiKey: optionKey || ((await $.env.get('CC_TRANSLATE_API_KEY')) ?? ''),
  }
}

/** Recent conversation for short prompts; any session access problem means no context. */
async function recentTurns($: $): Promise<ContextTurn[]> {
  let answer: unknown
  try {
    answer = await $.session.messages({ last: 12 })
  } catch {
    return []
  }
  if (!Array.isArray(answer)) return []
  const turns: ContextTurn[] = []
  for (const message of answer) {
    if (message === null || typeof message !== 'object') continue
    const role = (message as { role?: unknown }).role
    if (role !== 'user' && role !== 'assistant') continue
    const raw = (message as { text?: unknown }).text
    if (typeof raw !== 'string') continue
    const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    if (!text.trim() || (role === 'user' && text.startsWith('<'))) continue
    turns.push({ role, text })
  }
  return turns.slice(-3).map(turn => ({
    role: turn.role,
    text: turn.role === 'assistant' ? turn.text.slice(-600) : turn.text.slice(-200),
  }))
}

// Local patch (shikaizhong-design): on/off state resolution. The Orca status bar toggle
// writes ~/.config/cc-translate/enabled.json; the file wins over the plugin
// store (which /translate on|off writes), which wins over the configured
// default. The file is re-read at most every FILE_TTL_MS so the bar toggles
// take effect in running sessions within a couple of seconds.
const FILE_TTL_MS = 2000
let optionEnabled = true
let storeEnabled: boolean | undefined
let fileEnabled: boolean | undefined
let fileReadAt = Number.NEGATIVE_INFINITY

async function readFileState($: $): Promise<boolean | undefined> {
  const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE'))
  if (!home) return undefined
  try {
    const parsed: unknown = JSON.parse(await $.fs.read(`${home}/.config/cc-translate/enabled.json`))
    if (parsed !== null && typeof parsed === 'object' && typeof (parsed as { enabled?: unknown }).enabled === 'boolean') {
      return (parsed as { enabled: boolean }).enabled
    }
  } catch {
    // No override file, or one being written: fall back to store.
  }
  return undefined
}

/** Reads the saved on/off state; the file override is re-read on a TTL. */
async function restore($: $) {
  if (!restored) {
    restored = true
    const saved = await $.store.get('enabled').catch(() => undefined)
    if (typeof saved === 'boolean') storeEnabled = saved
  }
  const now = Date.now()
  if (now - fileReadAt >= FILE_TTL_MS) {
    fileReadAt = now
    fileEnabled = await readFileState($)
  }
  enabled = fileEnabled ?? storeEnabled ?? optionEnabled
}

/** Whether a typed prompt goes to the translator at all. */
function wantsTranslation(text: string): boolean {
  // Local patch (shikaizhong-design): mostly-English text passes through untouched. Below
  // this ratio the prompt is already dominantly English — translation adds
  // little but would round-trip the verbatim non-English evidence quotes that
  // Orca worker dispatch cards are required to preserve.
  return promptNeedsTranslation(text) && foreignRatio(text) >= 0.15
}

function draftKey(text: string, context: readonly ContextTurn[]): string {
  return JSON.stringify([text.trim(), context])
}

/** Restarts the pause after which the draft is translated, before the person presses Enter. */
function draftChanged($: $, text: string) {
  if (!optionAhead) return
  draftTimer?.cancel()
  draftTimer = undefined
  if (!wantsTranslation(text)) return
  draftTimer = $.clock.after(DRAFT_PAUSE_MS, () => {
    if (draftsInFlight >= DRAFTS_IN_FLIGHT) return draftChanged($, text) // look again after another pause
    void translateDraft($, text).catch(() => undefined)
  })
}

async function translateDraft($: $, text: string) {
  await restore($)
  if (!enabled) return
  const context = optionContext ? await recentTurns($) : []
  const key = draftKey(text, context)
  if (drafts.has(key)) return
  draftsInFlight++
  const pending = translatePrompt(deps($), bestModel(await config($, PROMPT_TIMEOUT_MS)), text, context)
  const draft: Draft = { pending }
  drafts.set(key, draft)
  if (drafts.size > DRAFTS_KEPT) drafts.delete(drafts.keys().next().value!)
  try {
    draft.english = await pending
  } catch {
    drafts.delete(key) // Enter translates it again and reports what goes wrong
  } finally {
    draftsInFlight--
  }
}

/** The prompt in English: from the draft when it is ready, else from whichever answer comes first. */
async function promptInEnglish($: $, text: string): Promise<string> {
  const context = optionContext ? await recentTurns($) : []
  const draft = drafts.get(draftKey(text, context))
  if (draft?.english !== undefined) return draft.english
  $.ui.toast(messages(lang).translating)
  const now = translatePrompt(deps($), await config($, PROMPT_TIMEOUT_MS), text, context)
  if (!draft) return now
  // Either may fail while the other succeeds; when both do, the fresh one says why.
  return Promise.any([draft.pending, now]).catch(() => now)
}

function settle($: $, message: string, text: string) {
  const blocks = settling.get(message) ?? []
  const same = blocks.findIndex(b => text.startsWith(b.text) || b.text.startsWith(text))
  if (same >= 0 && blocks[same]!.text === text) return // unchanged: its timer runs on
  if (same >= 0) blocks[same]!.timer.cancel()
  const entry: Settling = {
    text,
    timer: $.clock.after(SETTLE_MS, () => {
      const now = settling.get(message) ?? []
      const rest = now.filter(b => b !== entry)
      if (rest.length > 0) settling.set(message, rest)
      else settling.delete(message)
      translateLater($, text)
    }),
  }
  if (same >= 0) blocks[same] = entry
  else blocks.push(entry)
  settling.set(message, blocks)
}

function showStatus($: $) {
  // The Orca status bar toggle already shows the state, and this line would go
  // stale when it is clicked: with its file in charge, show nothing here.
  if (fileEnabled !== undefined) return $.ui.status(undefined)
  const t = messages(lang)
  $.ui.status(enabled ? t.statusOn(model) : t.statusOff)
}

async function loadGlossary($: $) {
  // Windows has USERPROFILE and usually no HOME.
  const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE'))
  if (!home) return
  let text: string
  try {
    text = await $.fs.read(`${home}/.config/cc-translate/glossary.json`)
  } catch {
    return // no glossary is fine
  }
  try {
    glossary = parseGlossary(text)
  } catch (err) {
    $.ui.toast(messages(lang).glossaryInvalid((err as Error).message))
  }
}

function translateLater($: $, en: string) {
  if (inFlight.has(en) || done.has(en)) return
  inFlight.add(en)
  void (async () => {
    try {
      const result = await translateReply(deps($), bestModel(await config($, REPLY_TIMEOUT_MS)), en)
      remember(en, result.text)
      if (result.errors.length > 0) {
        $.ui.toast(messages(lang).replyPartial(result.errors.length, result.errors[0] ?? ''))
      }
    } catch (err) {
      const reason = (err as Error).message
      failed.set(en, reason)
      if (failed.size > CACHE_LIMIT) failed.delete(failed.keys().next().value!)
      $.ui.toast(messages(lang).replyFailed(reason))
    } finally {
      inFlight.delete(en)
      $.ui.invalidate('ui.render')
    }
  })()
}

export const register: Register = (on, options) => {
  baseUrl = String(options.base_url ?? '')
  model = String(options.model ?? '')
  qualityModel = String(options.quality_model ?? '').trim()
  lang = String(options.lang || lang)
  optionKey = String(options.api_key ?? '').trim()
  optionEnabled = options.enabled !== false
  optionContext = options.context !== false
  optionAhead = options.ahead === true
  enabled = optionEnabled
  storeEnabled = undefined
  fileEnabled = undefined
  fileReadAt = Number.NEGATIVE_INFINITY
  restored = false
  extraBody = {}
  extraBodyError = ''
  const extra = String(options.extra_body ?? '').trim()
  if (extra) {
    try {
      const parsed: unknown = JSON.parse(extra)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a JSON object')
      extraBody = parsed as Record<string, unknown>
    } catch (err) {
      extraBodyError = (err as Error).message
    }
  }

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'translate',
      description: 'cc-translate: on | off | retry | reload | config | status',
      argumentHint: 'on|off|retry|reload|config|status',
    })
    await restore($)
    await loadGlossary($)
    const t = messages(lang)
    if (extraBodyError) $.ui.toast(t.extraBodyInvalid(extraBodyError))
    if (enabled && !baseUrl) $.ui.toast(t.noBaseUrl)
    else if (enabled && !optionKey && !(await $.env.get('CC_TRANSLATE_API_KEY'))) $.ui.toast(t.noKey)
    showStatus($)
    return next(e)
  })

  on('command.run', { command: 'translate' }, async ($, e) => {
    await restore($)
    const arg = e.args.trim().toLowerCase()
    if (arg === 'on' || arg === 'off') {
      storeEnabled = arg === 'on'
      await $.store.set('enabled', storeEnabled).catch(() => undefined)
      enabled = fileEnabled ?? storeEnabled ?? optionEnabled
      showStatus($)
      if (enabled) failed.clear()
      $.ui.invalidate('ui.render')
    } else if (arg === 'retry') {
      failed.clear()
      $.ui.invalidate('ui.render')
    } else if (arg === 'reload') {
      await loadGlossary($)
      failed.clear()
      done.clear()
      $.ui.invalidate('ui.render')
    }
    const terms = Object.keys(glossary).length
    const t = messages(lang)
    if (arg === 'config') {
      const envKey = await $.env.get('CC_TRANSLATE_API_KEY')
      const key = optionKey ? t.keyFromOption : envKey ? t.keyFromEnv : t.unset
      return {
        text: [
          t.configTitle,
          `  base_url   ${baseUrl || t.unset}`,
          `  model      ${model || t.unset}`,
          `  quality_model ${qualityModel || t.unset}`,
          `  api_key    ${key}`,
          `  extra_body ${JSON.stringify(extraBody)}`,
          `  lang       ${lang}`,
          `  context    ${optionContext ? 'on' : 'off'}`,
          `  ahead      ${optionAhead ? 'on' : 'off'}`,
          `  glossary   ~/.config/cc-translate/glossary.json (${t.glossaryLine(terms)})`,
          t.configHowTo,
          t.configExtraHint,
        ].join('\n'),
      }
    }
    // Local patch (shikaizhong-design): say when the status bar file override is in charge.
    const overrideNote = fileEnabled !== undefined ? `\n⚠ Orca 状态栏开关优先（enabled.json = ${fileEnabled}），/translate on|off 暂不生效 / the Orca status bar toggle wins while enabled.json exists` : ''
    return { text: t.summary(enabled, model, baseUrl, terms, failed.size) + overrideNote }
  })

  // Input: the person's own typed prompt becomes English, or is not sent.
  on('prompt.submit', async ($, e, next) => {
    await restore($)
    if (!enabled || e.command || e.isMeta || !isPersons(e.origin) || !wantsTranslation(e.text)) return next(e)
    let english: string
    try {
      english = await promptInEnglish($, e.text)
    } catch (err) {
      return { drop: messages(lang).dropFailed((err as Error).message) }
    }
    $.ui.log(`→ EN: ${english}`)
    return next({ ...e, text: english })
  })
    // Before `next`: refuse, so nothing enters. After it, the English prompt has
    // already entered, and `next(e)` only replays that settled answer (it does not
    // send `e` again); a drop there would fail the hook instead.
    .catch(($, e, next) => (next.called ? next(e) : { drop: messages(lang).dropError }))

  // The draft: translated once the person pauses, so that Enter need not wait.
  // Neither hook touches the box or holds up a key.
  on('prompt.edit', async ($, e, next) => {
    const box = await next(e)
    draftChanged($, box.text)
    return box
  })
  on('prompt.change', ($, e, next) => {
    draftChanged($, e.text)
    return next(e)
  })

  // A finished reply block is translated as it enters the conversation. The
  // drawing below waits for a block to stop changing, which costs a second.
  on('session.append', async ($, e, next) => {
    if (e.message.type === 'assistant' && !e.agentId) {
      await restore($)
      for (const block of e.message.content) {
        const text = block.type === 'text' ? block.text : undefined
        if (enabled && typeof text === 'string' && replyNeedsTranslation(text)) translateLater($, text)
      }
    }
    return next(e)
  })

  // Output: draw a reply block in the person's language once it has settled.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    await restore($)
    const text = e.props.text
    if (!enabled || !text || !replyNeedsTranslation(text)) return next(e)
    const shown = done.get(text)
    if (shown !== undefined) return next({ ...e, props: { ...e.props, text: shown } })
    if (failed.has(text) || inFlight.has(text)) return next(e)

    settle($, e.requestId, text)
    return next(e)
  })
}
