// Bounded metadata snapshots. Do not read files or infer removals from
// partial results: an unreadable or oversized directory fails the whole poll.
import { lstat, opendir, realpath } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { within } from './folders.js'

const workspace = (rt, bot) => bot.workDir ?? rt.teamFolder?.()
const denied = () => new Error('Choose a directory inside the Bot working folder, without links or private data.')

export async function folderRoot(rt, bot, source) {
  const base = workspace(rt, bot)
  if (!base || base !== source.base || bot.private) throw denied()
  const root = await realpath(base)
  if (root !== source.root) throw denied()
  const path = resolve(root, source.path)
  if (!within(path, root) || await rt.guarded(path) || await rt.privateClash(path)) throw denied()
  let dir = root
  for (const part of relative(root, path).split(sep).filter(Boolean)) {
    if (part.startsWith('.')) throw denied()
    dir = join(dir, part)
    if (!(await lstat(dir)).isDirectory()) throw denied()
  }
  if (await realpath(path) !== path) throw denied()
  return path
}

export async function folderSource(rt, bot, cfg) {
  const base = workspace(rt, bot)
  const { path = '.', extensions = [], ignore = [], maxDepth = 3, maxFiles = 500 } = cfg
  if (!base || typeof path !== 'string' || path.length > 1024 || !path.trim() || isAbsolute(path) ||
    path.split(/[\\/]/).includes('..') || /\p{Cc}/u.test(path)) throw denied()
  if (!Array.isArray(extensions) || extensions.length > 32 || !extensions.every(s => typeof s === 'string' && /^\.?[\w-]{1,24}$/.test(s)) ||
    !Array.isArray(ignore) || ignore.length > 32 || !ignore.every(s => typeof s === 'string' && s && s.length <= 100 && !/[\\/]/.test(s)) ||
    !Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 8 || !Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 1000) throw new Error('Invalid folder filters.')
  try {
    const root = await realpath(base)
    const source = { kind: 'folder', base, root, path: relative(root, resolve(root, path)) || '.', maxDepth, maxFiles,
      extensions: [...new Set(extensions.map(s => '.' + s.toLowerCase().replace(/^\./, '')))].sort(), ignore: [...new Set(ignore)].sort() }
    await folderRoot(rt, bot, source)
    return source
  } catch { throw denied() }
}

export async function folderProbe(rt, bot, source) {
  const root = await folderRoot(rt, bot, source)
  const items = []
  let visited = 0
  async function walk(dir, depth) {
    if (await realpath(dir) !== dir) throw denied()
    const handle = await opendir(dir)
    for await (const entry of handle) {
      if (++visited > 5000) throw new Error('Too many directory entries.')
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || source.ignore.includes(entry.name) || entry.isSymbolicLink()) continue
      const file = join(dir, entry.name)
      const info = await lstat(file)
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        if (depth < source.maxDepth) await walk(file, depth + 1)
      } else if (info.isFile() && (!source.extensions.length || source.extensions.includes(extname(file).toLowerCase()))) {
        const key = relative(root, file)
        if (items.length >= source.maxFiles || key.length > 512) throw new Error('Folder watch limit exceeded.')
        items.push({ key, changedAt: Math.floor(info.ctimeMs), version: [info.size, info.mtimeMs, info.ctimeMs, info.ino].join(':') })
      }
    }
    if (await realpath(dir) !== dir) throw denied()
  }
  await walk(root, 0)
  await folderRoot(rt, bot, source)
  return { items }
}
