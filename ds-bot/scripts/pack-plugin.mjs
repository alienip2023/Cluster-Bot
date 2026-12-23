// Build the release archive in an isolated directory. Keep the source tree and
// the entry DSH discovers untouched. Only the hot host graph is consolidated.
import { execFileSync } from 'node:child_process'
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const local = file => './' + relative(root, file).replaceAll('\\', '/')
const stage = await mkdtemp(join(tmpdir(), 'cluster-bot-pack-'))
const destination = resolve(process.argv[2] || '.')
const pack = (cwd, ...args) => JSON.parse(execFileSync(process.execPath, [
  process.env.npm_execpath, 'pack', '--ignore-scripts', '--json', ...args,
], { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }))[0]

try {
  const manifest = pack(root, '--dry-run')
  for (const { path } of manifest.files) {
    const out = join(stage, path)
    await mkdir(dirname(out), { recursive: true })
    await copyFile(join(root, path), out)
  }
  // Desktop rejects packages with unapproved build scripts. Ship Koffi's
  // loader with its existing pinned prebuilds, not its source-build hook.
  const manifestPath = join(stage, 'package.json')
  const pkg = JSON.parse(await readFile(manifestPath, 'utf8'))
  const koffi = join(root, 'node_modules/koffi')
  const native = JSON.parse(await readFile(join(koffi, 'package.json'), 'utf8'))
  if (native.version !== pkg.optionalDependencies.koffi || native.license !== 'MIT') throw new Error('Unexpected Koffi distribution')
  delete pkg.optionalDependencies.koffi
  for (const [name, version] of Object.entries(native.optionalDependencies)) {
    if (/^@koromix\/koffi-(darwin|win32)-/.test(name)) pkg.optionalDependencies[name] = version
  }
  pkg.imports['#koffi'] = './src/host/koffi.cjs'
  await build({
    entryPoints: [join(koffi, 'index.cjs')],
    outfile: join(stage, pkg.imports['#koffi']),
    platform: 'node', format: 'cjs', bundle: true, packages: 'external',
  })
  await appendFile(join(stage, 'NOTICE'), '\nKoffi loader:\n' + await readFile(join(koffi, 'LICENSE.txt'), 'utf8'))
  await writeFile(manifestPath, JSON.stringify(pkg, null, 2) + '\n')

  // Keep code mode optional and its sandbox worker in the original directory.
  // Bundle its synchronous dependencies separately to avoid a second file graph.
  await build({
    absWorkingDir: root,
    entryPoints: ['src/host/code-mode.js'],
    outfile: join(stage, 'src/host/code-mode.js'),
    platform: 'node',
    format: 'esm',
    target: 'node22',
    bundle: true,
    packages: 'external',
    external: ['./code-mode/sandbox-host.js', './code-mode/preflight.js'],
    minify: true,
    keepNames: true,
    charset: 'utf8',
  })
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['index.js'],
    platform: 'node',
    format: 'esm',
    target: 'node22',
    bundle: true,
    packages: 'external',
    // Preserve reflected function names (tool and runtime registration) and
    // public properties, but shorten local bindings in the release host.
    minify: true,
    charset: 'utf8',
    keepNames: true,
    write: false,
    plugins: [{
      name: 'keep-host-paths',
      setup(builder) {
        // Workers and lazy imports still live beside their source files.
        builder.onResolve({ filter: /^\./ }, args => {
          if (args.kind === 'dynamic-import' || args.path.endsWith('/sandbox-host.js')) {
            return { path: local(resolve(args.resolveDir, args.path)), external: true }
          }
        })
        builder.onLoad({ filter: /\.js$/ }, async ({ path }) => {
          const source = await readFile(path, 'utf8')
          if (source.includes('import.meta.dirname')) throw new Error('Unrelocated host directory: ' + local(path))
          const url = 'new URL(' + JSON.stringify(local(path)) + ', import.meta.url).href'
          return { contents: source.replaceAll('import.meta.url', url), loader: 'js' }
        })
      },
    }],
  })
  if (result.warnings.length || result.outputFiles.length !== 1) throw new Error('Unexpected host bundle output')
  await writeFile(join(stage, 'index.js'), result.outputFiles[0].contents)
  await mkdir(destination, { recursive: true })
  const archive = pack(stage, '--pack-destination', destination)
  console.log(archive.filename)
} finally {
  await rm(stage, { recursive: true, force: true })
}
