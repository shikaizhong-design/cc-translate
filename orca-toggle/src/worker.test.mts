import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { mountWorker, test } from 'orca/testing'
import * as workerModule from './worker'

const STATE_FILE = path.join(os.homedir(), '.config', 'cc-translate', 'enabled.json')

function readFileState(): boolean | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    if (parsed !== null && typeof parsed === 'object' && typeof (parsed as { enabled?: unknown }).enabled === 'boolean') {
      return (parsed as { enabled: boolean }).enabled
    }
  } catch {
    // missing or malformed
  }
  return undefined
}

function writeFileState(enabled: boolean): void {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true })
  fs.writeFileSync(STATE_FILE, JSON.stringify({ enabled }), 'utf8')
}

test('toggle command flips the state file and updates the status bar', async () => {
  const before = readFileState()
  writeFileState(true)
  try {
    const worker = await mountWorker(workerModule)

    // Toggle off: file must become {"enabled": false}, bar shows 关.
    const off = await worker.command('cctranslate.toggle')
    assert.equal(readFileState(), false)
    assert.match(String(off), /关闭/)

    // Toggle on again: file must become true, bar shows 开.
    const on = await worker.command('cctranslate.toggle')
    assert.equal(readFileState(), true)
    assert.match(String(on), /开启/)

    const barUpdates = worker.host.callsOf('statusBar.update')
    assert.ok(barUpdates.length >= 3, `expected >=3 status bar updates, got ${barUpdates.length}`)
    const last = barUpdates[barUpdates.length - 1] as { text?: string; tone?: string }
    assert.equal(last.text, '翻译: 开')
    assert.equal(last.tone, 'accent')
    await worker.deactivate()
  } finally {
    if (before === undefined) {
      try { fs.unlinkSync(STATE_FILE) } catch { /* keep */ }
    } else {
      writeFileState(before)
    }
  }
})

test('status command reports current state without flipping it', async () => {
  const before = readFileState()
  writeFileState(false)
  try {
    const worker = await mountWorker(workerModule)
    const out = await worker.command('cctranslate.status')
    assert.match(String(out), /关闭/)
    assert.equal(readFileState(), false)
    await worker.deactivate()
  } finally {
    if (before === undefined) {
      try { fs.unlinkSync(STATE_FILE) } catch { /* keep */ }
    } else {
      writeFileState(before)
    }
  }
})
