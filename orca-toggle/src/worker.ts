import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'

// The Claude Code plugin cc-translate reads this file on every prompt (2s TTL):
// it is the single source of truth for the on/off state. A missing file means
// enabled, matching the plugin's default.
const STATE_FILE = path.join(os.homedir(), '.config', 'cc-translate', 'enabled.json')

async function readState(): Promise<boolean> {
  try {
    const parsed: unknown = JSON.parse(await fs.promises.readFile(STATE_FILE, 'utf8'))
    if (parsed !== null && typeof parsed === 'object' && typeof (parsed as { enabled?: unknown }).enabled === 'boolean') {
      return (parsed as { enabled: boolean }).enabled
    }
  } catch {
    // Missing or malformed file: default to enabled.
  }
  return true
}

async function writeState(enabled: boolean): Promise<void> {
  await fs.promises.mkdir(path.dirname(STATE_FILE), { recursive: true })
  const tmp = STATE_FILE + '.tmp'
  await fs.promises.writeFile(tmp, JSON.stringify({ enabled }), 'utf8')
  await fs.promises.rename(tmp, STATE_FILE)
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const updateStatusBar = async (enabled: boolean): Promise<void> => {
    try {
      await orca.host.call('statusBar.update', {
        id: 'cctranslate-status',
        text: enabled ? '翻译: 开' : '翻译: 关',
        icon: 'globe',
        tone: enabled ? 'accent' : 'neutral',
        tooltip: enabled
          ? '中文 prompt 会译成英文再进 Claude（点击关闭，2 秒内生效）'
          : '翻译已关闭，prompt 原文直发（点击开启）',
      })
    } catch (error) {
      orca.log(`警告：状态栏更新失败：${String(error)}`)
    }
  }

  orca.commands.register('cctranslate.toggle', async () => {
    const current = await readState()
    const nextState = !current
    try {
      await writeState(nextState)
    } catch (error) {
      orca.log(`错误：写入开关状态失败：${String(error)}`)
      return `翻译开关写入失败：${String(error)}`
    }
    await updateStatusBar(nextState)
    const message = nextState ? '已开启 prompt 翻译' : '已关闭 prompt 翻译'
    void orca.host.call('notifications.show', { title: message, body: '2 秒内对运行中的 Claude Code 会话生效。' }).catch(() => {})
    return message
  })

  orca.commands.register('cctranslate.status', async () => {
    const current = await readState()
    await updateStatusBar(current)
    let size = '缺失（按开启处理）'
    try {
      size = `${(await fs.promises.stat(STATE_FILE)).size} 字节`
    } catch {
      // missing is fine
    }
    return [`prompt 翻译：${current ? '开启' : '关闭'}`, `状态文件：${STATE_FILE}（${size}）`].join('\n')
  })

  await updateStatusBar(await readState())
}
