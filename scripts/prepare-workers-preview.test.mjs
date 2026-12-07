import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
// Workers Vitest runs inside the Worker pool and cannot execute this install-time Node script.
import test from 'node:test' // eslint-disable-line test/no-import-node-test
import { parse } from 'jsonc-parser'
import {
  applyPreviewToGeneratedConfig,
  buildPreviewSettings,
  findD1Id,
  findKvId,
  parseJsonArray,
  patchPreviewWranglerConfig,
  PREVIEW_ANALYTICS_DATASET,
  shouldPrepareWorkersPreview,
} from './prepare-workers-preview.mjs'

const production = {
  d1Id: '49550c68-b3aa-4ceb-afde-c36cfb322531',
  kvId: '3e11f7b9a963491cbf78f4e7b8ea605a',
  vars: {
    NUXT_CF_ACCESS_AUD: 'audience',
    NUXT_CF_ACCESS_TEAM_DOMAIN: 'https://example.cloudflareaccess.com',
    NUXT_DATASET: 'kala_sink',
    NUXT_DISABLE_AUTO_BACKUP: 'true',
  },
}

test('prepares only non-production Workers Builds', () => {
  assert.equal(shouldPrepareWorkersPreview({}), false)
  assert.equal(shouldPrepareWorkersPreview({ WORKERS_CI: '1' }), false)
  assert.equal(shouldPrepareWorkersPreview({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'master' }), false)
  assert.equal(shouldPrepareWorkersPreview({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main' }), false)
  assert.equal(shouldPrepareWorkersPreview({
    WORKERS_CI: '1',
    WORKERS_CI_BRANCH: 'cursor/fix-qr-code-blank-3270',
  }), true)
})

test('finds preview resources by exact name', () => {
  assert.equal(findD1Id([
    { name: 'kala-sink', uuid: production.d1Id },
    { name: 'kala-sink-preview', uuid: 'preview-d1' },
  ], 'kala-sink-preview'), 'preview-d1')
  assert.equal(findKvId([
    { title: 'kala-sink-preview', id: 'preview-kv' },
  ], 'kala-sink-preview'), 'preview-kv')
  assert.throws(() => findD1Id([
    { name: 'kala-sink-preview', uuid: 'one' },
    { name: 'kala-sink-preview', uuid: 'two' },
  ], 'kala-sink-preview'))
})

test('refuses production resource ids', () => {
  assert.throws(() => buildPreviewSettings({
    d1Id: production.d1Id,
    kvId: 'preview-kv',
    production,
  }), /production D1 or KV/)
})

test('patches the config wrangler preview reads without production data', async () => {
  const source = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8')
  const previews = buildPreviewSettings({
    d1Id: '11111111-1111-1111-1111-111111111111',
    kvId: 'previewkvpreviewkvpreviewkv00',
    production,
  })
  const patched = patchPreviewWranglerConfig(source, {
    workerName: 'kala-sink',
    compatibilityDate: '2026-07-13',
    compatibilityFlags: ['nodejs_compat'],
    runWorkerFirst: ['/', '/s/*'],
    previews,
  })
  const config = parse(patched)

  assert.equal(config.name, 'kala-sink')
  assert.equal(config.main, '.output/server/index.mjs')
  assert.deepEqual(config.assets.run_worker_first, ['/', '/s/*'])
  assert.equal(config.previews.d1_databases[0].database_name, 'kala-sink-preview')
  assert.equal(config.previews.vars.NUXT_DATASET, PREVIEW_ANALYTICS_DATASET)
  assert.equal(config.previews.analytics_engine_datasets[0].dataset, PREVIEW_ANALYTICS_DATASET)
  assert.equal(patched.includes(production.d1Id), false)
  assert.equal(patched.includes(production.kvId), false)
  assert.equal(config.d1_databases[0].database_id, 'ef964055-65bf-4b78-b109-ac9c9290ae62')
  assert.equal(config.routes, undefined)
})

test('keeps the Nitro entrypoint when retargeting the generated config', () => {
  const previews = buildPreviewSettings({
    d1Id: '11111111-1111-1111-1111-111111111111',
    kvId: 'previewkvpreviewkvpreviewkv00',
    production,
  })
  const generated = applyPreviewToGeneratedConfig({
    name: 'sink',
    main: 'index.mjs',
    assets: { binding: 'ASSETS', directory: '../public' },
    compatibility_flags: ['nodejs_compat', 'no_nodejs_compat_v2'],
  }, {
    workerName: 'kala-sink',
    runWorkerFirst: ['/', '/s/*'],
    previews,
  })

  assert.equal(generated.name, 'kala-sink')
  assert.equal(generated.main, 'index.mjs')
  assert.equal(generated.assets.directory, '../public')
  assert.deepEqual(generated.assets.run_worker_first, ['/', '/s/*'])
  assert.deepEqual(generated.compatibility_flags, ['nodejs_compat', 'no_nodejs_compat_v2'])
  assert.equal(generated.previews.d1_databases[0].database_id, '11111111-1111-1111-1111-111111111111')
})

test('parses a JSON array surrounded by Wrangler logs', () => {
  assert.deepEqual(parseJsonArray('warning [info]\n[{"name":"kala-sink-preview","uuid":"abc"}]\n'), [
    { name: 'kala-sink-preview', uuid: 'abc' },
  ])
})
