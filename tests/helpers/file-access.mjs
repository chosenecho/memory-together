import assert from 'node:assert/strict'
import nodeFs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { isAbsolute, relative, sep } from 'node:path'

function relativeInside(root, target) {
  const rel = relative(root, String(target))
  if (rel === '') return ''
  if (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) return rel.split(sep).join('/')
  return null
}

// Count actual synchronous filesystem work performed under one memory tree.
// The store imports these functions as named exports, so refresh Node's ESM
// builtin bindings while the patch is active. Only synchronous access is
// counted; test fixtures and snapshot blob I/O use node:fs/promises.
export async function trackFileAccess(root, run) {
  const original = { readdirSync: nodeFs.readdirSync, readFileSync: nodeFs.readFileSync }
  const access = { readdir: [], readFile: [] }
  nodeFs.readdirSync = function (target, ...rest) {
    const rel = relativeInside(root, target)
    if (rel !== null) access.readdir.push(rel)
    return original.readdirSync.call(this, target, ...rest)
  }
  nodeFs.readFileSync = function (target, ...rest) {
    const rel = relativeInside(root, target)
    if (rel !== null) access.readFile.push(rel)
    return original.readFileSync.call(this, target, ...rest)
  }
  syncBuiltinESMExports()
  try {
    return { value: await run(), access }
  } finally {
    nodeFs.readdirSync = original.readdirSync
    nodeFs.readFileSync = original.readFileSync
    syncBuiltinESMExports()
  }
}

export function assertSingleRawCollection(access, { directories, files }) {
  assert.deepEqual(
    access.readFile.slice().sort(),
    files.slice().sort(),
    'every memory file must be read exactly once during one raw collection',
  )
  assert.deepEqual(
    [...new Set(access.readdir)].sort(),
    directories.slice().sort(),
    'every memory directory must be enumerated, including nested child directories',
  )
  assert.ok(
    access.readdir.length <= directories.length * 2,
    `directory enumeration must stay within safety walk plus one raw scan: ${access.readdir.join(', ')}`,
  )
}
