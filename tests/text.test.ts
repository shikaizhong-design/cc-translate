import { describe, expect, test } from 'claude-code/testing'

import {
  chunk,
  glossaryHints,
  hollow,
  hasForeignProse,
  looksLikeComment,
  parseGlossary,
  promptNeedsTranslation,
  refill,
  replyNeedsTranslation,
  requiredLiterals,
  splitFences,
  untranslatedLetters,
} from '../hooks/text'

describe('promptNeedsTranslation', () => {
  test('Chinese prompt is translated', () => {
    expect(promptNeedsTranslation('帮我修一下登录的 bug')).toBe(true)
  })
  test('English, slash commands and shell lines pass through', () => {
    expect(promptNeedsTranslation('fix the login bug')).toBe(false)
    expect(promptNeedsTranslation('/compact 总结一下')).toBe(false)
    expect(promptNeedsTranslation('/plugin:configure 你好')).toBe(false)
    expect(promptNeedsTranslation('!ls 目录')).toBe(false)
    expect(promptNeedsTranslation('café résumé')).toBe(false)
  })
  test('a leading absolute path is a path, not a slash command', () => {
    expect(promptNeedsTranslation('/Users/me/图.png 看一下')).toBe(true)
  })
})

describe('requiredLiterals', () => {
  test('markers, quoted paths and inline code are required whole', () => {
    expect(requiredLiterals('看看 [Image #3] 和 [Pasted text abc]')).toEqual(['[Image #3]', '[Pasted text abc]'])
    expect(requiredLiterals(`打开 '/Users/me/a b/微信图片.png' 看看`)).toEqual(['/Users/me/a b/微信图片.png'])
    expect(requiredLiterals('打开 "/tmp/a b/设计.png" 然后结束')).toEqual(['/tmp/a b/设计.png'])
    expect(requiredLiterals('改一下 `src/foo.ts` 里面')).toEqual(['`src/foo.ts`'])
  })

  test('URLs, mentions and paths keep a non-Latin tail through an extension', () => {
    const cases: [string, string[]][] = [
      ['看 https://example.com/files/微信图片.png 吧', ['https://example.com/files/微信图片.png']],
      ['看 src/foo.ts里面', ['src/foo.ts']],
      ['看 @src/页面/登录.tsx 里面', ['@src/页面/登录.tsx']],
    ]
    for (const [input, want] of cases) expect(requiredLiterals(input)).toEqual(want)
  })

  test('a non-Latin tail without an extension is cut before its first non-Latin letter', () => {
    expect(requiredLiterals('看 https://zh.wikipedia.org/wiki/钱币')).toEqual(['https://zh.wikipedia.org/wiki/'])
    expect(requiredLiterals('看 /a/b看看这个')).toEqual(['/a/b'])
  })

  test('with `whole`, a tail that starts a new name is required too', () => {
    expect(requiredLiterals('打开 /tmp/报表 看看', true)).toEqual(['/tmp/报表'])
    expect(requiredLiterals('看 https://example.com/search?q=翻译 结果', true)).toEqual(['https://example.com/search?q=翻译'])
    expect(requiredLiterals('看 /a/b看看这个', true)).toEqual(['/a/b'])
  })

  test('Windows paths and quoted relative paths count', () => {
    expect(requiredLiterals('打开 C:\\Users\\me\\设计.png 看看')).toEqual(['C:\\Users\\me\\设计.png'])
    expect(requiredLiterals('打开 "docs/a b/设计.png" 看看')).toEqual(['docs/a b/设计.png'])
    for (const input of ['"和/或"', '"A/B 测试"', 'a:b 可以']) expect(requiredLiterals(input)).toEqual([])
    expect(requiredLiterals('他说 "改 src/a.ts"')).toEqual(['src/a.ts'])
  })

  test('escaped spaces stay inside a path, and trailing punctuation is dropped', () => {
    expect(requiredLiterals('看 /Users/me/My\\ Files/a.txt 吧')).toEqual(['/Users/me/My\\ Files/a.txt'])
    expect(requiredLiterals('看 /tmp/a.txt. 然后')).toEqual(['/tmp/a.txt'])
  })

  test('quoted mentions and relative directory paths count', () => {
    expect(requiredLiterals('看 @"docs/a b/设计.png" 吧')).toEqual(['@"docs/a b/设计.png"'])
    expect(requiredLiterals('看 src/components/ 里面')).toEqual(['src/components/'])
  })

  test('plain prose with slashes is not a path', () => {
    for (const input of ['和/或', 'A/B', '24/7', '是/否', '1/2', '/']) {
      expect(requiredLiterals(input)).toEqual([])
    }
  })

  test('literals are de-duplicated in order and fenced code is not scanned', () => {
    expect(requiredLiterals('src/a.ts src/a.ts /tmp/z.ts')).toEqual(['src/a.ts', '/tmp/z.ts'])
    expect(requiredLiterals('```\nsrc/foo.ts\n```\n看 src/bar.ts')).toEqual(['src/bar.ts'])
  })
})

describe('untranslatedLetters', () => {
  test('quoted words present in the source are allowed verbatim', () => {
    expect(untranslatedLetters('Change "提交" to "确认上线"', '把“提交”改成“确认上线”')).toBe(false)
  })

  test('a quoted word absent from the source, or bare Chinese, is untranslated', () => {
    expect(untranslatedLetters('Change "提交" to "确认上线"', '把“提交”改成“确认”')).toBe(true)
    expect(untranslatedLetters('Change 提交', '把“提交”改掉')).toBe(true)
  })

  test('a path present in both source and output is allowed', () => {
    expect(untranslatedLetters('Open /Users/me/资料/订单.xlsx and check it', '打开 /Users/me/资料/订单.xlsx 看看')).toBe(false)
  })

  test('a file name present in the source is allowed even unquoted', () => {
    expect(untranslatedLetters('Open 订单.xlsx now', '打开 订单.xlsx 看看')).toBe(false)
  })

  test('a short parenthesised name present in the source is allowed', () => {
    expect(untranslatedLetters('the Haiyue (海岳) project', '说说海岳项目')).toBe(false)
    expect(untranslatedLetters('the project （海岳）', '说说海岳项目')).toBe(false)
  })

  test('the source given back in quotes is untranslated', () => {
    for (const out of ['"写测试"', '「写测试」', '(写测试)']) expect(untranslatedLetters(out, '写测试')).toBe(true)
    expect(untranslatedLetters('"提交" (Submit)', '「提交」')).toBe(false)
    expect(untranslatedLetters('3:00', '下午3点')).toBe(false)
  })

  test('a quoted passage may span lines', () => {
    expect(untranslatedLetters('Send this:\n"第一行\n第二行"', '原样发：\n"第一行\n第二行"')).toBe(false)
    expect(untranslatedLetters('Send this:\n‘第一行\n第二行’', '原样发：\n‘第一行\n第二行’')).toBe(false)
    expect(untranslatedLetters('A 5" screen\nthen "提交" (Submit)', '5" 的屏\n然后「提交」')).toBe(false)
  })

  test('apostrophes around a quoted label do not hide it', () => {
    expect(untranslatedLetters(`I've told you, haven't I? Don't touch "欢迎回来,旅人" (Welcome back), it's fine`, '文案 "欢迎回来,旅人" 不许碰')).toBe(false)
    expect(untranslatedLetters("Don't touch 欢迎, it's fine", '不要碰欢迎')).toBe(true)
  })

  test('an identifier joined with _ or - is allowed when it is in the source', () => {
    expect(untranslatedLetters('Name the folder TODO_待签', '名字就叫 TODO_待签')).toBe(false)
    expect(untranslatedLetters('Name the folder TODO_待办', '名字就叫 TODO_待签')).toBe(true)
  })

  test('a source word followed by its English meaning is allowed', () => {
    expect(untranslatedLetters('Switch the unit back to 万 (ten thousand)', '单位换回万吧')).toBe(false)
    expect(untranslatedLetters('Switch the unit back to 万, then stop', '单位换回万吧')).toBe(true)
    expect(untranslatedLetters('Switch it to 亿 (hundred million)', '单位换回万吧')).toBe(true)
    // a typo corrected inside the quoted word (登陆 -> 登录) must not block the prompt
    expect(untranslatedLetters('Do not write "登录交接" (login handover)', '不要写登陆交接')).toBe(false)
  })

  test('a name that is only an underscore and Chinese is allowed, and so is a glossed amount', () => {
    expect(untranslatedLetters('Add _已核 to the end of the name.', '名字后面加个_已核')).toBe(false)
    expect(untranslatedLetters('Pull the ones between 45万 (450k) and 50万 (500k).', '45到50之间的拎出来')).toBe(false)
    expect(untranslatedLetters('Pull the 等级 ones and _其他.', '等级拎出来')).toBe(true)
  })

  test('long or unknown parenthesised non-Latin text is untranslated', () => {
    const long = '这是一个非常非常长的名字'.repeat(2)
    expect(untranslatedLetters(`the name (${long})`, `说说${long}`)).toBe(true)
    expect(untranslatedLetters('the Haiyue (海岳) project', '说说别的项目')).toBe(true)
  })
})

test('very long runs without spaces are checked quickly', () => {
  const started = Date.now()
  for (const unit of ['中', 'a_', '/', '中/', "'", '中-', '.a', '中a', '中a/']) {
    const text = unit.repeat(50_000 / unit.length)
    requiredLiterals(text)
    untranslatedLetters(text, text)
    looksLikeComment(text, text)
  }
  expect(Date.now() - started).toBeLessThan(2000)
})

test('hasForeignProse ignores what must be kept as written', () => {
  for (const input of ['/Users/me/图.png', '/tmp/报表', '`提交`']) expect(hasForeignProse(input)).toBe(false)
  for (const input of ['/tmp/报表 看看', '/a/b看看', '提交']) expect(hasForeignProse(input)).toBe(true)
})

describe('looksLikeComment', () => {
  test('a preamble or a refusal is flagged, ordinary sentences are not', () => {
    for (const out of ['Sure, here is the translation: Write tests.', "Here's the English translation:\nWrite tests.", 'Translation: Write tests.', "I can't help with that.", 'Sorry, I can’t help with that.']) {
      expect(looksLikeComment(out, '写测试')).toBe(true)
    }
    for (const out of ['Here is the file.', "I can't open it.", 'Sure, go ahead.']) expect(looksLikeComment(out, '好的那个文件')).toBe(false)
    expect(looksLikeComment("I can't help with that.", '这个我帮不了')).toBe(false)
    expect(looksLikeComment("I can't help with that.", '我无能为力。')).toBe(false)
  })

  test('a 300-character reply to a short prompt is a comment', () => {
    expect(looksLikeComment('x'.repeat(300), '打到一半就倒了')).toBe(true)
  })

  test('ordinary translations of short and long prompts are not comments', () => {
    const cases: [number, number][] = [
      [1, 8],
      [12, 80],
      [200, 1000],
    ]
    for (const [sourceLength, outputLength] of cases) {
      expect(looksLikeComment('x'.repeat(outputLength), '字'.repeat(sourceLength))).toBe(false)
    }
  })

  test('translator meta-commentary is flagged', () => {
    expect(looksLikeComment("I appreciate you reaching out, but I'm a translation engine.", '你好')).toBe(true)
    expect(looksLikeComment('I cannot access external URLs.', '你好')).toBe(true)
  })

  test('a source that itself asks about translation is not flagged by the phrase rule', () => {
    expect(looksLikeComment('I am a translation engine', '翻译 engine 是什么意思')).toBe(false)
  })
})

describe('replyNeedsTranslation', () => {
  test('English prose yes; Chinese, or code only, no', () => {
    expect(replyNeedsTranslation('I fixed the bug in auth.ts.')).toBe(true)
    expect(replyNeedsTranslation('我修好了 auth.ts 里的 bug。')).toBe(false)
    expect(replyNeedsTranslation('```ts\nconst a = "hello"\n```')).toBe(false)
  })
})

const MD = ['Here is the fix:', '', '```ts', 'const a = 1 // retry', '```', '', 'Then run:', '~~~~bash', 'npm test', '~~~~', 'Done.'].join('\n')

describe('fences', () => {
  test('splitFences joins back exactly, one part per fence', () => {
    const parts = splitFences(MD)
    expect(parts.map(p => p.text).join('\n')).toBe(MD)
    expect(parts.filter(p => p.kind === 'fence').length).toBe(2)
  })
  test('hollow sends no code, refill puts it back byte for byte', () => {
    const h = hollow(MD)
    expect(h.text).not.toContain('const a')
    expect(h.text).not.toContain('npm test')
    expect(h.text).toContain('```ts\n```')
    const zh = h.text.replace('Here is the fix:', '修复如下：').replace('Then run:', '然后运行：').replace('Done.', '完成。')
    expect(refill(zh, h.fences)).toBe(MD.replace('Here is the fix:', '修复如下：').replace('Then run:', '然后运行：').replace('Done.', '完成。'))
  })
  test('a lost code block is an error', () => {
    const h = hollow(MD)
    expect(() => refill('修复如下：', h.fences)).toThrow()
  })
  test('an unclosed fence runs to the end', () => {
    const parts = splitFences('Intro\n```\ncode\nmore')
    expect(parts.map(p => p.kind)).toEqual(['prose', 'fence'])
  })
})

describe('chunk', () => {
  const para = (n: number) => `Paragraph ${n} ` + 'word '.repeat(40)
  const long = [para(1), '', para(2), '', '```', 'x\n\ny', '```', '', para(3)].join('\n')
  test('short text is one chunk', () => {
    expect(chunk('short', 100)).toEqual(['short'])
  })
  test('long text splits at blank lines and joins back exactly', () => {
    const parts = chunk(long, 250)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.join('\n')).toBe(long)
  })
  test('never cuts inside a fence', () => {
    for (const p of chunk(long, 10)) {
      expect((p.match(/^```/gm)?.length ?? 0) % 2).toBe(0)
    }
  })
})

describe('glossary', () => {
  test('parses an object of strings and refuses anything else', () => {
    expect(parseGlossary('{"算子": "operator"}')).toEqual({ 算子: 'operator' })
    expect(() => parseGlossary('[1]')).toThrow()
    expect(() => parseGlossary('{"a": 1}')).toThrow()
  })
  test('hints both ways, only for terms present', () => {
    const g = { 算子: 'operator', 张量: 'tensor' }
    expect(glossaryHints(g, '这个算子很慢')).toEqual(['算子 => operator'])
    expect(glossaryHints(g, 'The Operator is slow', true)).toEqual(['operator => 算子'])
  })
})

describe('Windows line endings', () => {
  const md = 'Run this:\r\n\r\n```bash\r\nnpm test\r\n```\r\n\r\nDone.'
  test('fences in CRLF text are found and joined back exactly', () => {
    const parts = splitFences(md)
    expect(parts.map(p => p.text).join('\n')).toBe(md)
    expect(parts.filter(p => p.kind === 'fence').length).toBe(1)
  })
  test('hollow and refill keep CRLF code byte for byte', () => {
    const h = hollow(md)
    expect(h.text).not.toContain('npm test')
    expect(refill(h.text.replace('Run this:', '运行：'), h.fences)).toBe(md.replace('Run this:', '运行：'))
  })
  test('chunks of CRLF text join back exactly', () => {
    const long = Array.from({ length: 6 }, (_, i) => `Paragraph ${i} ` + 'w '.repeat(60)).join('\r\n\r\n')
    expect(chunk(long, 200).join('\n')).toBe(long)
  })
})
