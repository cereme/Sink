import { spawnSync } from 'node:child_process'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyEdits, modify, parse, printParseErrorCode } from 'jsonc-parser'

const rootDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const wranglerPath = path.join(rootDir, 'wrangler.jsonc')
const generatedWranglerPath = path.join(rootDir, '.output', 'server', 'wrangler.json')
const productionConfigPath = path.join(rootDir, 'wrangler.kala.json')
const migrateConfigPath = path.join(rootDir, 'wrangler.preview-migrate.jsonc')
const wranglerBin = path.join(rootDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js')

export const PREVIEW_WORKER_NAME = 'kala-sink'
export const PREVIEW_D1_NAME = 'kala-sink-preview'
export const PREVIEW_KV_TITLE = 'kala-sink-preview'
export const PREVIEW_ANALYTICS_DATASET = 'kala_sink_preview'

export const PREVIEW_READY_SQL = `INSERT INTO link_migration_runs (id, scanned, inserted, skipped, expired, force, status, created_at, updated_at)
SELECT 'preview-ready', 0, 0, 0, 0, 0, 'completed', 1, 1
WHERE NOT EXISTS (SELECT 1 FROM link_migration_runs WHERE status = 'completed');`

const jsoncFormat = {
  formattingOptions: {
    insertSpaces: true,
    tabSize: 2,
  },
}

export function shouldPrepareWorkersPreview(env = process.env) {
  if (env.WORKERS_CI !== '1')
    return false

  const branch = env.WORKERS_CI_BRANCH?.trim() ?? ''
  return branch !== '' && branch !== 'master' && branch !== 'main'
}

export function findD1Id(databases, name) {
  const matches = databases.filter(database => database?.name === name)
  if (matches.length > 1)
    throw new Error(`Multiple D1 databases are named ${name}`)
  if (matches.length === 0)
    return null

  return matches[0].uuid || matches[0].database_id || matches[0].id || null
}

export function findKvId(namespaces, title) {
  const matches = namespaces.filter(namespace => namespace?.title === title)
  if (matches.length > 1)
    throw new Error(`Multiple KV namespaces are titled ${title}`)

  return matches[0]?.id ?? null
}

export function previewVars(productionVars) {
  const audience = productionVars?.NUXT_CF_ACCESS_AUD
  const teamDomain = productionVars?.NUXT_CF_ACCESS_TEAM_DOMAIN
  if (!audience || !teamDomain)
    throw new Error('wrangler.kala.json is missing Cloudflare Access preview variables')

  return {
    NUXT_CF_ACCESS_AUD: audience,
    NUXT_CF_ACCESS_TEAM_DOMAIN: teamDomain,
    NUXT_DATASET: PREVIEW_ANALYTICS_DATASET,
    NUXT_DISABLE_AUTO_BACKUP: 'true',
  }
}

export function buildPreviewSettings({ d1Id, kvId, production }) {
  if (!d1Id || !kvId)
    throw new Error('Preview D1 and KV ids are required')
  if (d1Id === production.d1Id || kvId === production.kvId)
    throw new Error('Refusing to attach production D1 or KV to a Worker Preview')

  return {
    vars: previewVars(production.vars),
    kv_namespaces: [
      { binding: 'KV', id: kvId },
    ],
    d1_databases: [
      {
        binding: 'DB',
        database_name: PREVIEW_D1_NAME,
        database_id: d1Id,
        migrations_dir: 'drizzle',
      },
    ],
    analytics_engine_datasets: [
      { binding: 'ANALYTICS', dataset: PREVIEW_ANALYTICS_DATASET },
    ],
    ai: { binding: 'AI' },
  }
}

export function applyPreviewToGeneratedConfig(config, patch) {
  return {
    ...config,
    name: patch.workerName,
    assets: {
      ...(config.assets ?? {}),
      run_worker_first: patch.runWorkerFirst,
    },
    previews: patch.previews,
  }
}

export function patchPreviewWranglerConfig(source, patch) {
  const replacements = [
    [['name'], patch.workerName],
    [['compatibility_date'], patch.compatibilityDate],
    [['compatibility_flags'], patch.compatibilityFlags],
    [['assets', 'run_worker_first'], patch.runWorkerFirst],
    [['previews'], patch.previews],
  ]

  return replacements.reduce((text, [pointer, value]) => {
    return applyEdits(text, modify(text, pointer, value, jsoncFormat))
  }, source)
}

export function parseJsonArray(output) {
  const end = output.lastIndexOf(']')
  for (let start = output.lastIndexOf('[', end); start !== -1; start = output.lastIndexOf('[', start - 1)) {
    try {
      const parsed = JSON.parse(output.slice(start, end + 1))
      if (Array.isArray(parsed))
        return parsed
    }
    catch {
      // Keep scanning. Wrangler can print brackets in log lines before the JSON.
    }
  }

  throw new Error('Wrangler did not return a JSON array')
}

function parseJsonc(source, label) {
  const errors = []
  const value = parse(source, errors, { allowTrailingComma: true })
  if (errors.length > 0) {
    const details = errors
      .map(error => `${printParseErrorCode(error.error)} at offset ${error.offset}`)
      .join(', ')
    throw new Error(`Failed to parse ${label}: ${details}`)
  }
  return value
}

function productionResources(config) {
  const d1 = config.d1_databases?.find(binding => binding.binding === 'DB')
  const kv = config.kv_namespaces?.find(binding => binding.binding === 'KV')
  if (!d1?.database_id || !kv?.id)
    throw new Error('wrangler.kala.json is missing production D1 or KV ids')

  return {
    d1Id: d1.database_id,
    kvId: kv.id,
    vars: config.vars ?? {},
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    runWorkerFirst: config.assets?.run_worker_first,
  }
}

function runWrangler(args) {
  const result = spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd: rootDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  })

  if (result.error)
    throw result.error
  if (result.status !== 0) {
    const detail = [result.stderr, result.stdout].filter(Boolean).join('\n').trim()
    throw new Error(`wrangler ${args.join(' ')} failed (${result.status})\n${detail}`)
  }

  return result.stdout ?? ''
}

function runInherited(command, args, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    stdio: 'inherit',
    env,
  })

  if (result.error)
    throw result.error
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(' ')} failed (${result.status})`)
}

function ensureD1(productionD1Id) {
  const existing = findD1Id(parseJsonArray(runWrangler(['d1', 'list', '--json'])), PREVIEW_D1_NAME)
  if (existing === productionD1Id)
    throw new Error('Refusing to use the production D1 database for a Worker Preview')
  if (existing)
    return existing

  try {
    runWrangler(['d1', 'create', PREVIEW_D1_NAME, '--location', 'apac'])
  }
  catch (error) {
    console.warn('Creating the preview D1 database in Asia Pacific failed; retrying without a location hint.')
    console.warn(error instanceof Error ? error.message : error)
    runWrangler(['d1', 'create', PREVIEW_D1_NAME])
  }

  const created = findD1Id(parseJsonArray(runWrangler(['d1', 'list', '--json'])), PREVIEW_D1_NAME)
  if (!created)
    throw new Error(`D1 database ${PREVIEW_D1_NAME} was not created`)
  if (created === productionD1Id)
    throw new Error('Refusing to use the production D1 database for a Worker Preview')

  return created
}

function ensureKv(productionKvId) {
  const existing = findKvId(parseJsonArray(runWrangler(['kv', 'namespace', 'list'])), PREVIEW_KV_TITLE)
  if (existing === productionKvId)
    throw new Error('Refusing to use the production KV namespace for a Worker Preview')
  if (existing)
    return existing

  runWrangler(['kv', 'namespace', 'create', PREVIEW_KV_TITLE])
  const created = findKvId(parseJsonArray(runWrangler(['kv', 'namespace', 'list'])), PREVIEW_KV_TITLE)
  if (!created)
    throw new Error(`KV namespace ${PREVIEW_KV_TITLE} was not created`)
  if (created === productionKvId)
    throw new Error('Refusing to use the production KV namespace for a Worker Preview')

  return created
}

function migrationConfig(d1Id) {
  return {
    name: 'kala-sink-preview-migrate',
    compatibility_date: '2026-07-13',
    d1_databases: [
      {
        binding: 'DB',
        database_name: PREVIEW_D1_NAME,
        database_id: d1Id,
        migrations_dir: 'drizzle',
      },
    ],
  }
}

async function preparePreviewDatabase(d1Id) {
  await writeFile(migrateConfigPath, `${JSON.stringify(migrationConfig(d1Id), null, 2)}\n`)
  try {
    runWrangler(['d1', 'migrations', 'apply', 'DB', '--remote', '--config', migrateConfigPath])
    runWrangler([
      'd1',
      'execute',
      'DB',
      '--remote',
      '--yes',
      '--json',
      '--config',
      migrateConfigPath,
      '--command',
      PREVIEW_READY_SQL,
    ])
  }
  finally {
    await unlink(migrateConfigPath).catch((error) => {
      if (error.code !== 'ENOENT')
        throw error
    })
  }
}

function buildApp() {
  runInherited(process.execPath, [path.join(rootDir, 'scripts', 'build-sphere.js')])
  runInherited(process.execPath, [path.join(rootDir, 'node_modules', 'nuxt', 'bin', 'nuxt.mjs'), 'build'], {
    ...process.env,
    NODE_OPTIONS: '--max-old-space-size=8192',
    NUXT_TELEMETRY_DISABLED: '1',
  })
}

async function main() {
  if (!shouldPrepareWorkersPreview())
    return

  const branch = process.env.WORKERS_CI_BRANCH
  console.log(`Preparing an isolated Worker Preview for ${branch}`)

  const production = productionResources(parseJsonc(await readFile(productionConfigPath, 'utf8'), 'wrangler.kala.json'))
  const d1Id = ensureD1(production.d1Id)
  const kvId = ensureKv(production.kvId)
  await preparePreviewDatabase(d1Id)

  const previewPatch = {
    workerName: PREVIEW_WORKER_NAME,
    compatibilityDate: production.compatibilityDate,
    compatibilityFlags: production.compatibilityFlags,
    runWorkerFirst: production.runWorkerFirst,
    previews: buildPreviewSettings({ d1Id, kvId, production }),
  }
  const source = await readFile(wranglerPath, 'utf8')
  const patched = patchPreviewWranglerConfig(source, previewPatch)
  assertPreviewIsIsolated(parseJsonc(patched, 'wrangler.jsonc'), production)
  await writeFile(wranglerPath, patched)

  // Nitro copies wrangler.jsonc into .output/server/wrangler.json, and `wrangler preview` reads that copy.
  buildApp()
  const generated = JSON.parse(await readFile(generatedWranglerPath, 'utf8'))
  const generatedPreview = applyPreviewToGeneratedConfig(generated, previewPatch)
  assertPreviewIsIsolated(generatedPreview, production)
  await writeFile(generatedWranglerPath, `${JSON.stringify(generatedPreview, null, 2)}\n`)
  console.log(`Worker Preview config now targets ${generatedPreview.name} with isolated D1 and KV`)
}

function assertPreviewIsIsolated(config, production) {
  if (config.name !== PREVIEW_WORKER_NAME)
    throw new Error(`Preview config targets ${config.name || 'an unnamed Worker'} instead of ${PREVIEW_WORKER_NAME}`)
  if (config.previews?.d1_databases?.[0]?.database_id === production.d1Id)
    throw new Error('Preview config still points at the production D1 database')
  if (config.previews?.kv_namespaces?.[0]?.id === production.kvId)
    throw new Error('Preview config still points at the production KV namespace')
}

const isEntrypoint = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isEntrypoint) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
