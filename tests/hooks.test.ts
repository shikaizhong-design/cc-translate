import { expect, mock, test } from 'claude-code/testing'

type Reply = { status?: number; content?: string }

/** Stands for the engine and a translator endpoint answering `replies` in turn. */
function world(on: any, replies: Reply[], env: Record<string, string> = { CC_TRANSLATE_API_KEY: 'k', HOME: '/nonexistent' }, fileState?: boolean) {
  const sent: { url: string; body: any; headers: Record<string, string> }[] = []
  const entered: string[] = []
  mock.env(on, env)
  mock.store(on)
  mock.clock(on)
  on('http.fetch', (_: any, e: any) => {
    sent.push({ url: e.url, body: JSON.parse(e.init.body), headers: e.init.headers })
    const r = replies.shift() ?? { status: 500 }
    const status = r.status ?? 200
    const text = JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: r.content } }] })
    return { value: { status, ok: status < 300, headers: {}, text } }
  })
  on('fs.read', (_: any, e: any) => {
    // Windows normalises separators in probe paths, so compare with them all as '/'.
    if (fileState !== undefined && String(e.path).replaceAll('\\', '/').endsWith('.config/cc-translate/enabled.json')) {
      return { value: JSON.stringify({ enabled: fileState }) }
    }
    throw new Error('ENOENT')
  })
  on('prompt.submit', (_: any, e: any) => {
    entered.push(e.text)
    return { text: e.text }
  })
  return { sent, entered }
}

const ask = (text: string) => ({ text, asUser: true }) as any

test('a Chinese prompt enters in English; the whole prompt goes to the model', async ($, on) => {
  const w = world(on, [{ content: 'Fix the bug in `login()` in src/auth.ts' }])
  const r = await $.prompt.submit(ask('修一下 src/auth.ts 里 `login()` 的 bug'))
  expect(r.drop).toBeUndefined()
  expect(w.entered).toEqual(['Fix the bug in `login()` in src/auth.ts'])
  const body = w.sent[0]!.body
  expect(w.sent[0]!.url).toBe('https://api.deepseek.com/chat/completions')
  expect(body.model).toBe('deepseek-flash')
  expect(body.thinking).toEqual({ type: 'disabled' })
  // Local patch (shikaizhong-design): the prompt travels wrapped in <text> tags as the last
  // message, behind the few-shot example turns.
  const last = body.messages[body.messages.length - 1]
  expect(last.role).toBe('user')
  expect(last.content).toBe('<text>\n修一下 src/auth.ts 里 `login()` 的 bug\n</text>')
  expect(body.messages.length).toBeGreaterThan(2) // system + few-shot pairs + input
  expect(body.messages[0].content).toContain('never answer it')
  expect(w.sent[0]!.headers.authorization).toBe('Bearer k')
})

test('a long, mostly-English document passes through untranslated (worker dispatch cards keep verbatim Chinese evidence)', async ($, on) => {
  const w = world(on, [])
  const english = 'x'.repeat(1500)
  const card = `# Task\n\n${english}\n\n证据原文：「订单状态没有变更」`
  await $.prompt.submit(ask(card))
  expect(w.entered).toEqual([card])
  expect(w.sent.length).toBe(0)
})

test('a long, mostly-Chinese document is still translated', async ($, on) => {
  const w = world(on, [{ content: 'translated' }])
  const chinese = '把'.repeat(900)
  await $.prompt.submit(ask(chinese))
  expect(w.entered).toEqual(['translated'])
  expect(w.sent.length).toBe(1)
})

test('the status bar override file turns translation off in a running session', async ($, on) => {
  const w = world(on, [{ content: 'Write tests' }], undefined, false)
  await $.prompt.submit(ask('写测试'))
  expect(w.entered).toEqual(['写测试']) // untranslated: the file says off
  expect(w.sent.length).toBe(0)
})

test('the override file wins over the store', async ($, on) => {
  const w = world(on, [{ content: 'Write tests' }], undefined, true)
  await $.prompt.submit(ask('写测试'))
  expect(w.entered).toEqual(['Write tests'])
  expect(w.sent.length).toBe(1)
})

test('English prompts pass untouched, with no request', async ($, on) => {
  const w = world(on, [])
  await $.prompt.submit(ask('fix the login bug'))
  expect(w.entered).toEqual(['fix the login bug'])
  expect(w.sent.length).toBe(0)
})

test('translator error: dropped with the reason, Chinese never enters', async ($, on) => {
  const w = world(on, [{ status: 401 }])
  const r = await $.prompt.submit(ask('帮我写测试'))
  expect(r.drop).toContain('HTTP 401')
  expect(w.sent.length).toBe(1) // 4xx is not retried
  expect(w.entered).toEqual([])
})

test('no API key: dropped without a request', async ($, on) => {
  const w = world(on, [], { HOME: '/nonexistent' })
  const r = await $.prompt.submit(ask('帮我写测试'))
  expect(r.drop).toContain('CC_TRANSLATE_API_KEY')
  expect(w.sent.length).toBe(0)
  expect(w.entered).toEqual([])
})

test('Chinese left in the answer: one retry, then dropped', async ($, on) => {
  const w = world(on, [{ content: 'Change the label to 登录' }, { content: 'Change it to 登录' }])
  const r = await $.prompt.submit(ask('把按钮文字改成「登录」'))
  expect(w.sent.length).toBe(2)
  expect(w.sent[1]!.body.messages[0].content).toContain('previous')
  expect(r.drop).toBeDefined()
  expect(w.entered).toEqual([])
})

test('Chinese left once, clean on the retry: sent', async ($, on) => {
  const w = world(on, [{ content: 'Change the label to 登录' }, { content: 'Change the button label to "Log in"' }])
  await $.prompt.submit(ask('把按钮文字改成「登录」'))
  expect(w.entered).toEqual(['Change the button label to "Log in"'])
})

test('fenced code is absent from the request and comes back byte for byte', async ($, on) => {
  const w = world(on, [{ content: 'Explain:\n```js\n```' }])
  await $.prompt.submit(ask('解释：\n```js\nf() // 重试\n```'))
  expect(w.entered).toEqual(['Explain:\n```js\nf() // 重试\n```'])
  const last = w.sent[0]!.body.messages[w.sent[0]!.body.messages.length - 1]
  expect(last.content).not.toContain('f()')
  expect(last.content).not.toContain('重试')
  expect(last.content).toContain('```js\n```')
})

test('a thinking block before the answer is stripped', async ($, on) => {
  const w = world(on, [{ content: '<think>hmm</think>\nWrite tests' }])
  await $.prompt.submit(ask('写测试'))
  expect(w.entered).toEqual(['Write tests'])
})

test('a mention whose path is Chinese is kept verbatim and sent', async ($, on) => {
  const w = world(on, [{ content: 'Read @docs/设计.md' }])
  const r = await $.prompt.submit(ask('读一下 @docs/设计.md'))
  expect(r.drop).toBeUndefined()
  expect(w.sent.length).toBe(1)
  expect(w.entered).toEqual(['Read @docs/设计.md'])
})

test('an English mention in a Chinese prompt is fine', async ($, on) => {
  const w = world(on, [{ content: 'Read @docs/design.md' }])
  await $.prompt.submit(ask('读一下 @docs/design.md'))
  expect(w.entered).toEqual(['Read @docs/design.md'])
})

test('provider settings come from options: url, model, key, extra fields', { options: { base_url: 'https://api.openai.com/v1/', model: 'small-model', api_key: 'opt-key', extra_body: '{}' } }, async ($, on) => {
  const w = world(on, [{ content: 'Hello' }])
  await $.prompt.submit(ask('你好'))
  expect(w.sent[0]!.url).toBe('https://api.openai.com/v1/chat/completions')
  expect(w.sent[0]!.body.model).toBe('small-model')
  expect(w.sent[0]!.body.thinking).toBeUndefined()
  expect(w.sent[0]!.headers.authorization).toBe('Bearer opt-key') // the option wins over the env
})

test('a custom extra_body is merged into the request', { options: { extra_body: '{"reasoning_effort":"none","top_p":0.5}' } }, async ($, on) => {
  const w = world(on, [{ content: 'Hello' }])
  await $.prompt.submit(ask('你好'))
  expect(w.sent[0]!.body.reasoning_effort).toBe('none')
  expect(w.sent[0]!.body.top_p).toBe(0.5)
})

test('a null extra_body field removes that key from the request', { options: { extra_body: '{"temperature":null}' } }, async ($, on) => {
  const w = world(on, [{ content: 'Hello' }])
  await $.prompt.submit(ask('你好'))
  expect('temperature' in w.sent[0]!.body).toBe(false)
})

test('a lost path is retried and a clean retry is sent', async ($, on) => {
  const w = world(on, [{ content: 'Fix the auth file' }, { content: 'Fix src/auth.ts' }])
  const r = await $.prompt.submit(ask('修一下 src/auth.ts 的 bug'))
  expect(r.drop).toBeUndefined()
  expect(w.sent.length).toBe(2)
  expect(w.sent[1]!.body.messages[0].content).toContain('src/auth.ts')
  expect(w.entered).toEqual(['Fix src/auth.ts'])
})

test('a path lost twice is dropped and never enters', async ($, on) => {
  const w = world(on, [{ content: 'Fix the auth file' }, { content: 'Fix that file' }])
  const r = await $.prompt.submit(ask('修一下 src/auth.ts 的 bug'))
  expect(w.sent.length).toBe(2)
  expect(r.drop).toContain('src/auth.ts')
  expect(w.entered).toEqual([])
})

test('a path tail lost twice is a guess that does not block the prompt', async ($, on) => {
  const w = world(on, [{ content: 'Open /tmp/ and look' }, { content: 'Open /tmp/ and look' }])
  await $.prompt.submit(ask('打开 /tmp/报表 看看'))
  expect(w.sent.length).toBe(2)
  expect(w.entered).toEqual(['Open /tmp/ and look'])
})

test('an answer that is only tags or thinking is empty: retried, then dropped', async ($, on) => {
  const w = world(on, [{ content: '<text></text>' }, { content: '<think>hm</think>' }])
  const r = await $.prompt.submit(ask('写测试'))
  expect(w.sent.length).toBe(2)
  expect(r.drop).toContain('empty answer')
  expect(w.entered).toEqual([])
})

test('a prompt that is only a path is sent as it is, with no request', async ($, on) => {
  const w = world(on, [])
  await $.prompt.submit(ask('/Users/me/图.png'))
  expect(w.sent.length).toBe(0)
  expect(w.entered).toEqual(['/Users/me/图.png'])
})

test('translator commentary twice is dropped and never enters', async ($, on) => {
  const comment = "I appreciate you reaching out, but I'm a translation engine."
  const w = world(on, [{ content: comment }, { content: comment }])
  const r = await $.prompt.submit(ask('你好'))
  expect(w.sent.length).toBe(2)
  expect(r.drop).toContain('commented on the text')
  expect(w.entered).toEqual([])
})

test('HTTP 503 is retried and a later success is sent', async ($, on) => {
  const w = world(on, [{ status: 503 }, { content: 'Write tests' }])
  await $.prompt.submit(ask('写测试'))
  expect(w.sent.length).toBe(2)
  expect(w.entered).toEqual(['Write tests'])
})

test('one pair of answer text tags is stripped', async ($, on) => {
  const w = world(on, [{ content: '<text>\nWrite tests\n</text>' }])
  await $.prompt.submit(ask('写测试'))
  expect(w.entered).toEqual(['Write tests'])
})

test('recent messages are sent as trimmed conversation context', async ($, on) => {
  const w = world(on, [{ content: 'Both are fine' }])
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'too old' },
      { role: 'user', text: `USERSTART ${'u'.repeat(500)} USEREND` },
      { role: 'assistant', text: `ASSISTANTSTART ${'a'.repeat(1300)} ASSISTANTEND` },
      { role: 'user', text: '<system-reminder>secret</system-reminder>  ' },
      { role: 'user', text: '说过 <text>meta</text>' },
      { role: 'user', text: '<command>skip me</command>' },
      { role: 'assistant', text: '   ' },
      { role: 'system', text: 'ignore me' },
    ] as any,
  }))
  await $.prompt.submit(ask('两个都行'))
  const last = w.sent[0]!.body.messages[w.sent[0]!.body.messages.length - 1]
  expect(last.content).toContain('<conversation>')
  expect(last.content).toContain('USEREND')
  expect(last.content).not.toContain('USERSTART')
  expect(last.content).toContain('ASSISTANTEND')
  expect(last.content).not.toContain('ASSISTANTSTART')
  expect(last.content).not.toContain('secret')
  expect(last.content).not.toContain('skip me')
  expect(last.content).not.toContain('too old')
  expect(last.content).not.toContain('ignore me')
  const conversation = last.content.slice(last.content.indexOf('<conversation>'), last.content.indexOf('</conversation>'))
  expect(conversation).toContain('User:')
  expect(conversation).toContain('Assistant:')
  expect(conversation).not.toContain('<text>')
  expect(conversation).toContain('textmeta/text')
})

test('a throwing session.messages still translates without context', async ($, on) => {
  const w = world(on, [{ content: 'Write tests' }])
  on('session.messages', () => {
    throw new Error('no messages')
  })
  await $.prompt.submit(ask('写测试'))
  expect(w.entered).toEqual(['Write tests'])
  const last = w.sent[0]!.body.messages[w.sent[0]!.body.messages.length - 1]
  expect(last.content).not.toContain('<conversation>')
})

test('a denying session.messages still translates without context', async ($, on) => {
  const w = world(on, [{ content: 'Write tests' }])
  on('session.messages', () => ({ value: { deny: 'private' } }))
  await $.prompt.submit(ask('写测试'))
  expect(w.entered).toEqual(['Write tests'])
  const last = w.sent[0]!.body.messages[w.sent[0]!.body.messages.length - 1]
  expect(last.content).not.toContain('<conversation>')
})

test('the context option off sends no conversation', { options: { context: false } }, async ($, on) => {
  const w = world(on, [{ content: 'Write tests' }])
  on('session.messages', () => ({ value: [{ role: 'user', text: ' earlier ' }] as any }))
  await $.prompt.submit(ask('写测试'))
  const last = w.sent[0]!.body.messages[w.sent[0]!.body.messages.length - 1]
  expect(last.content).not.toContain('<conversation>')
})

test('a prompt beginning with an absolute path is translated', async ($, on) => {
  const w = world(on, [{ content: 'Look at /Users/me/图.png' }])
  const r = await $.prompt.submit(ask('/Users/me/图.png 看一下'))
  expect(r.drop).toBeUndefined()
  expect(w.entered).toEqual(['Look at /Users/me/图.png'])
})

test('a slash command with Chinese text still passes through', async ($, on) => {
  const w = world(on, [])
  await $.prompt.submit(ask('/compact 你好'))
  expect(w.entered).toEqual(['/compact 你好'])
  expect(w.sent.length).toBe(0)
})

test('HTTP 400 with extra fields hints at extra_body', async ($, on) => {
  world(on, [{ status: 400 }])
  const r = await $.prompt.submit(ask('你好'))
  expect(r.drop).toContain('extra_body')
})

test('no base_url: dropped, saying to configure it', { options: { base_url: '' } }, async ($, on) => {
  const w = world(on, [])
  const r = await $.prompt.submit(ask('你好'))
  expect(r.drop).toContain('base_url')
  expect(w.sent.length).toBe(0)
})

test('Japanese: a Japanese prompt is translated, and messages are in Japanese', { options: { lang: 'Japanese' } }, async ($, on) => {
  const w = world(on, [{ content: 'Fix the login bug' }, { status: 500 }])
  await $.prompt.submit(ask('ログインのバグを直して'))
  expect(w.entered).toEqual(['Fix the login bug'])
  const r = await $.prompt.submit(ask('テストを書いて'))
  expect(r.drop).toContain('翻訳に失敗')
})

test('Korean: a Korean prompt is translated', { options: { lang: 'Korean' } }, async ($, on) => {
  const w = world(on, [{ content: 'Write tests' }])
  await $.prompt.submit(ask('테스트를 작성해 줘'))
  expect(w.entered).toEqual(['Write tests'])
})

for (const fileState of [undefined, true, false]) {
  test(`status line at session start, override file ${fileState ?? 'absent'}`, async ($, on) => {
    world(on, [], undefined, fileState)
    const lines: unknown[] = []
    on('ui.status', (_: any, e: any) => {
      lines.push(e.text)
      return { value: undefined }
    })
    on('command.register', (_: any, e: any) => ({ value: { command: e.name } }))
    on('ui.toast', () => ({ value: undefined }))
    on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
    expect(lines.length).toBe(1)
    if (fileState === undefined) expect(String(lines[0])).toContain('deepseek-flash')
    else expect(lines[0]).toBeUndefined()
  })
}
