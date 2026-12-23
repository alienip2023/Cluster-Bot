// s50 / merge plan I14: what `npm pack` would ship. The merged package.json must keep this fork's files[]
// (src/gateway/ is not part of upstream's), its name and its repository (alienip2023), and the pack must be
// self-contained: every relative import of every packed .js file resolves to a file that is in the pack.
// `npm pack --dry-run --json` is the real packer's own answer; nothing is written, no network is used.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const npmCli = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')]
  .find(file => typeof file === 'string' && /(?:^|[\\/])npm-cli\.js$/i.test(file) && existsSync(file))
const packArgs = ['pack', '--dry-run', '--json', '--ignore-scripts']
const packOptions = { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
const packedJson = npmCli
  ? execFileSync(process.execPath, [npmCli, ...packArgs], packOptions)
  : process.platform === 'win32'
    ? execFileSync('npm.cmd', packArgs, { ...packOptions, shell: true })
    : execFileSync('npm', packArgs, packOptions)
const pack = JSON.parse(packedJson)[0]
const packed = new Set(pack.files.map(file => file.path))

test('M-pack-identity: the package is still this fork\'s — name ds-bot, repository/homepage/bugs under alienip2023, a matching Cluster-Bot tag', () => {
  assert.equal(pkg.name, 'ds-bot')
  assert.equal(pack.name, 'ds-bot')
  assert.match(pkg.repository.url, /github\.com\/alienip2023\/Cluster-Bot(\.git)?$/)
  assert.equal(pkg.repository.directory, 'ds-bot')
  assert.match(pkg.homepage, /github\.com\/alienip2023\/Cluster-Bot/)
  assert.match(pkg.bugs.url, /github\.com\/alienip2023\/Cluster-Bot/)
  assert.match(pkg.version, /^4\.\d+\.\d+$/)
  assert.equal(pkg.clusterBotRelease, 'ds-v' + pkg.version.replace(/\.0$/, ''))
  assert.equal(pack.version, pkg.version)
})

test('M-pack-gateway: every file of src/gateway/ is in the pack, and so are the entry, the bundles and the patch', () => {
  const gateway = readdirSync(join(ROOT, 'src/gateway')).filter(name => name.endsWith('.js'))
  assert.ok(gateway.length >= 7)
  for (const name of gateway) assert.ok(packed.has(`src/gateway/${name}`), `src/gateway/${name}`)
  for (const file of ['index.js', 'client.js', 'office.js', 'web-search.js', 'cordis.patch.yml', 'package.json', 'README.md', 'NOTICE', 'LICENSE']) assert.ok(packed.has(file), file)
  assert.ok(pkg.files.includes('src/gateway/'))
})

test('M-pack-closed: every relative import of every packed .js file resolves inside the pack (nothing the package needs is left out)', () => {
  const missing = []
  for (const path of packed) {
    if (!path.endsWith('.js') || path === 'client.js' || path === 'office.js' || path === 'web-search.js') continue
    const text = readFileSync(join(ROOT, path), 'utf8')
    for (const match of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = posix.normalize(posix.join(posix.dirname(path), match[1]))
      if (!packed.has(target)) missing.push(`${path} -> ${target}`)
    }
  }
  assert.deepEqual(missing, [])
})

test('M-pack-no-secrets: no file the pack ships is a state file, a credentials file or a test fixture', () => {
  const bad = [...packed].filter(path => /(^|\/)(state\.json|\.credentials\.yaml|\.env[^/]*|test\/|dev\/|node_modules\/)/.test(path))
  assert.deepEqual(bad, [])
})

test('Desktop archive keeps native file checks without the Koffi install script', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cluster-bot-release-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const args = ['run', 'pack:plugin', '--', dir]
  if (npmCli) execFileSync(process.execPath, [npmCli, ...args], packOptions)
  else execFileSync('npm', args, { ...packOptions, shell: process.platform === 'win32' })
  execFileSync('tar', ['-xzf', pack.filename], { cwd: dir })
  const path = join(dir, 'package', 'package.json')
  const release = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(release.optionalDependencies.koffi, undefined)
  for (const platform of ['darwin-arm64', 'darwin-x64', 'win32-arm64', 'win32-x64', 'win32-ia32']) {
    assert.equal(release.optionalDependencies['@koromix/koffi-' + platform], pkg.optionalDependencies.koffi)
  }
  const local = createRequire(path)
  assert.equal(local.resolve('#koffi'), join(dir, 'package', 'src', 'host', 'koffi.cjs'))
  if (['darwin', 'win32'].includes(process.platform)) {
    symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'junction')
    assert.equal(local('#koffi').version, pkg.optionalDependencies.koffi)
  }
})
