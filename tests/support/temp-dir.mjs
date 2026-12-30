// Tracks temporary directories and child processes created by tests so every
// directory is removed on teardown or process exit, even when a test fails.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after } from 'node:test'

const dirs = new Set()
const children = new Set()

function cleanup() {
  for (const child of children) {
    try {
      child.kill('SIGKILL')
    } catch {
      // already exited
    }
  }
  children.clear()
  for (const dir of dirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // best-effort teardown
    }
  }
  dirs.clear()
}

after(cleanup)
process.once('exit', cleanup)

export function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.add(dir)
  return dir
}

export function removeTempDir(dir) {
  dirs.delete(dir)
  fs.rmSync(dir, { recursive: true, force: true })
}

export function trackChild(child) {
  children.add(child)
  child.once('exit', () => children.delete(child))
  return child
}
