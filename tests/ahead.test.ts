import { expect, mock, test } from 'claude-code/testing'

const AHEAD = { options: { ahead: true, model: 'fast', quality_model: 'good' } }

/** `answer` names each request by its model and may hold it back until the test lets it go. */
function world(on: any, answer: (model: string, text: string) => string | Promise<string> | undefined) {
  const sent: string[] = []
  const entered: string[] = []
  mock.env(on, { CC_TRANSLATE_API_KEY: 'k', HOME: '/nonexistent' })
  mock.store(on)
  const clock = mock.clock(on)
  on('fs.read', () => {
    throw new Error('ENOENT')
  })
  on('ui.toast', () => ({ value: undefined }))
  on('http.fetch', async (_: any, e: any) => {
    const body = JSON.parse(e.init.body)
    const text = body.messages.at(-1).content.replace(/^[\s\S]*<text>\n|\n<\/text>$/g, '')
    sent.push(`${body.model}: ${text}`)
    const content = await answer(body.model, text)
    if (content === undefined) return { value: { status: 500, ok: false, headers: {}, text: '' } }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ choices: [{ message: { content } }] }) } }
  })
  on('prompt.edit', (_: any, e: any) => {
    const text = e.text.slice(0, e.start) + e.inputText + e.text.slice(e.end)
    return { text, cursor: text.length }
  })
  on('prompt.change', (_: any, e: any) => ({ text: e.text }))
  on('prompt.submit', (_: any, e: any) => {
    entered.push(e.text)
    return { text: e.text }
  })
  return { sent, entered, clock }
}

const type = (before: string, inputText: string) =>
  ({ origin: { kind: 'composer' }, text: before, cursor: before.length, start: before.length, end: before.length, inputText }) as any
const ask = (text: string) => ({ text, asUser: true }) as any

test('a draft is translated in a pause by the better model, and Enter sends that', AHEAD, async ($, on) => {
  const w = world(on, model => (model === 'good' ? 'Write the tests' : 'fast answer'))
  await ($ as any).prompt.edit(type('', '写'))
  await w.clock.advance(200)
  await ($ as any).prompt.edit(type('写', '测试'))
  await w.clock.advance(200)
  expect(w.sent).toEqual([]) // still typing
  await w.clock.advance(300)
  expect(w.sent).toEqual(['good: 写测试'])
  await $.prompt.submit(ask('写测试'))
  expect(w.entered).toEqual(['Write the tests'])
  expect(w.sent.length).toBe(1)
})

test('dictated text, which arrives without a key press, is translated ahead too', AHEAD, async ($, on) => {
  const w = world(on, () => 'Write the tests')
  await ($ as any).prompt.change({ text: '写测试', cursor: 3, origin: { kind: 'engine' } } as any)
  await w.clock.advance(500)
  expect(w.sent).toEqual(['good: 写测试'])
})

test('a draft changed after the pause is not used', AHEAD, async ($, on) => {
  const w = world(on, (model, text) => (text === '写测试' ? 'Write the tests' : 'Do not write the tests'))
  await ($ as any).prompt.edit(type('', '写测试'))
  await w.clock.advance(500)
  await $.prompt.submit(ask('别写测试'))
  expect(w.entered).toEqual(['Do not write the tests'])
  expect(w.sent).toEqual(['good: 写测试', 'fast: 别写测试'])
})

test('a draft is not used once the conversation has moved on', AHEAD, async ($, on) => {
  const w = world(on, model => (model === 'good' ? 'The first one' : 'The second one'))
  let last = 'Pick a colour.'
  on('session.messages', () => ({ value: [{ role: 'assistant', text: last }] as any }))
  await ($ as any).prompt.edit(type('', '就这个'))
  await w.clock.advance(500)
  last = 'Pick a size.'
  await $.prompt.submit(ask('就这个'))
  expect(w.entered).toEqual(['The second one'])
})

test('Enter while the draft is under way takes whichever answer comes first', AHEAD, async ($, on) => {
  const w = world(on, model => (model === 'good' ? new Promise<string>(() => {}) : 'Write the tests'))
  await ($ as any).prompt.edit(type('', '写测试'))
  await w.clock.advance(500)
  await $.prompt.submit(ask('写测试'))
  expect(w.entered).toEqual(['Write the tests'])
  expect(w.sent).toEqual(['good: 写测试', 'fast: 写测试'])
})

test('a failed draft does not stop the prompt', AHEAD, async ($, on) => {
  const w = world(on, model => (model === 'good' ? undefined : 'Write the tests'))
  await ($ as any).prompt.edit(type('', '写测试'))
  await w.clock.advance(500)
  const r = await $.prompt.submit(ask('写测试'))
  expect(r.drop).toBeUndefined()
  expect(w.entered).toEqual(['Write the tests'])
})

test('commands, shell lines and English drafts are not sent ahead', AHEAD, async ($, on) => {
  const w = world(on, () => 'x')
  for (const text of ['/commit 修复登录', '! echo 你好', 'write the tests', '']) {
    await ($ as any).prompt.change({ text, cursor: text.length, origin: { kind: 'engine' } } as any)
    await w.clock.advance(500)
  }
  expect(w.sent).toEqual([])
})

test('no draft leaves the machine unless the option is on', async ($, on) => {
  const w = world(on, () => 'x')
  await ($ as any).prompt.edit(type('', '写测试'))
  await w.clock.advance(5000)
  expect(w.sent).toEqual([])
})

test('the second try of a prompt goes to the better model', AHEAD, async ($, on) => {
  const w = world(on, model => (model === 'good' ? 'Fix src/a.ts' : 'Fix that file'))
  await $.prompt.submit(ask('修一下 src/a.ts 这个文件'))
  expect(w.entered).toEqual(['Fix src/a.ts'])
  expect(w.sent.map(s => s.split(':')[0])).toEqual(['fast', 'good'])
})

test('typing on does not pile up requests, and the last draft still gets its turn', AHEAD, async ($, on) => {
  const release: (() => void)[] = []
  const w = world(on, (_, text) => new Promise<string>(done => release.push(() => done(`EN ${text.length}`))))
  let text = ''
  for (const part of ['写', '测', '试', '啊', '吧']) {
    await ($ as any).prompt.edit(type(text, part))
    text += part
    await w.clock.advance(400)
  }
  expect(w.sent.length).toBe(3)
  release.forEach(go => go())
  await w.clock.advance(400)
  expect(w.sent.at(-1)).toBe('good: 写测试啊吧')
  release.at(-1)!()
  await w.clock.advance(1)
  await $.prompt.submit(ask(text))
  expect(w.entered).toEqual(['EN 5'])
})
