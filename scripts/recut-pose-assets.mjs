/**
 * 模块：多窗长姿态样例数据准备脚本（数据资产 · 2026-12-31）
 * 职责：清理 data_pose/data_video 中非主样例的 11 条 split-test 残留行，再以超管身份调用现有 /api/split-plans 流程，用同一份 qiqi_large_20261228123023.csv + 视频切出 3/4/5 秒窗口到 runtime-data/media/pose-assets/{3s,4s,5s}。
 * 边界：仅在 annotation_result 为 0 时清理残留；保留现有 89 条主 2 秒数据与 model_data/split-test 文件；不打印密码或 Cookie；一次性本地脚本，不参与构建。
 * 关联：apps/api/src/routes/split-plans.ts、apps/api/src/split/*、apps/api/.env、docs/adr/ADR-0016。
 */
import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const requireFromApi = createRequire(new URL('../apps/api/package.json', import.meta.url))
const { Client } = requireFromApi('pg')

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const MAIN_CSV_NAME = 'qiqi_large_20261228123023.csv'
const MAIN_CSV_PATH = resolve(REPO_ROOT, 'model_data/csv', MAIN_CSV_NAME)
const VIDEO_DIR = resolve(REPO_ROOT, 'model_data/video')
const TARGET_SECONDS = [3, 4, 5]

function readEnv() {
  const text = readFileSync(resolve(REPO_ROOT, 'apps/api/.env'), 'utf8')
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const index = trimmed.indexOf('=')
    if (index < 0) continue
    const key = trimmed.slice(0, index).trim()
    let value = trimmed.slice(index + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    values[key] = value
  }
  return values
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

function fail(message) {
  throw new Error(message)
}

async function cleanFixtureRows(env) {
  const client = new Client({ connectionString: env.DATABASE_URL })
  await client.connect()
  try {
    const annotationCount = Number((await client.query('SELECT count(*)::int AS c FROM annotation_result')).rows[0].c)
    if (annotationCount > 0) {
      fail(`annotation_result 已有 ${annotationCount} 行，为保护标注结果拒绝清理测试残留`)
    }
    const fixtures = await client.query(
      'SELECT txt_id, video_id FROM data_pose WHERE source_table <> $1 ORDER BY video_id ASC',
      [MAIN_CSV_NAME],
    )
    const videoIds = [...new Set(fixtures.rows.map((row) => row.video_id))]
    if (fixtures.rows.length === 0) {
      console.log('[clean] 没有需要清理的测试残留行')
      return
    }
    await client.query('BEGIN')
    await client.query('DELETE FROM data_pose WHERE source_table <> $1', [MAIN_CSV_NAME])
    await client.query('DELETE FROM data_video WHERE video_id = ANY($1::int[])', [videoIds])
    await client.query('COMMIT')
    console.log(`[clean] 已删除测试残留 data_pose ${fixtures.rows.length} 行、data_video ${videoIds.length} 行`)
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    await client.end()
  }
}

async function apiJson(baseUrl, path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options)
  const text = await response.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  return { response, data, text }
}

async function login(baseUrl, password) {
  const { response, data } = await apiJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'superadmin', password }),
  })
  if (response.status !== 200) fail(`超管登录失败：HTTP ${response.status} ${data?.error ?? ''}`)
  const setCookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [response.headers.get('set-cookie') ?? '']
  const raw = setCookies.find((item) => item.startsWith('nine_axis_session='))
  if (!raw) fail('登录响应未返回 nine_axis_session Cookie')
  return raw.split(';')[0]
}

async function waitForPlan(baseUrl, cookie, planId, targetStatuses, timeoutMs, label) {
  const started = Date.now()
  for (;;) {
    const { response, data } = await apiJson(baseUrl, '/api/split-plans/current', {
      headers: { cookie },
    })
    if (response.status !== 200) fail(`${label} 查询当前计划失败：HTTP ${response.status}`)
    const plan = data?.plan
    if (plan && plan.planId === planId) {
      if (targetStatuses.includes(plan.status)) return plan
      if (plan.status === 'failed') {
        fail(`${label} 失败：${plan.error?.code ?? 'UNKNOWN'} ${plan.error?.message ?? ''}`)
      }
    }
    if (Date.now() - started > timeoutMs) fail(`${label} 超时（${Math.round(timeoutMs / 1000)}s）`)
    await sleep(800)
  }
}

async function cutWindowSeconds(baseUrl, cookie, seconds) {
  const outputDir = resolve(REPO_ROOT, `runtime-data/media/pose-assets/${seconds}s`)
  if (existsSync(outputDir) && readdirSync(outputDir).length > 0) {
    fail(`输出目录已存在且非空：${outputDir}，请先手工清理后再运行`)
  }
  const form = new FormData()
  form.append('file', new Blob([readFileSync(MAIN_CSV_PATH)], { type: 'text/csv' }), MAIN_CSV_NAME)
  form.append('videoDir', VIDEO_DIR)
  form.append('outputDir', outputDir)
  form.append('windowSeconds', String(seconds))
  form.append('ignoreMismatchedVideos', 'true')

  console.log(`[${seconds}s] 上传 CSV 并扫描计划（输出：${outputDir}）`)
  const created = await apiJson(baseUrl, '/api/split-plans', {
    method: 'POST',
    headers: { cookie },
    body: form,
  })
  if (created.response.status !== 202) {
    fail(`[${seconds}s] 创建计划失败：HTTP ${created.response.status} ${created.data?.message ?? created.text}`)
  }
  const planId = created.data.planId
  const review = await waitForPlan(baseUrl, cookie, planId, ['pending_review'], 180_000, `[${seconds}s] 扫描`)
  console.log(`[${seconds}s] 待审阅：${review.plan.windowCount} 窗，警告 ${review.plan.warnings?.length ?? 0} 条`)

  const confirmed = await apiJson(baseUrl, `/api/split-plans/${planId}/confirm`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ planHash: review.plan.planHash, acknowledgedWarnings: true }),
  })
  if (confirmed.response.status !== 202) {
    fail(`[${seconds}s] 确认执行失败：HTTP ${confirmed.response.status} ${confirmed.data?.message ?? confirmed.text}`)
  }
  const done = await waitForPlan(baseUrl, cookie, planId, ['completed'], 20 * 60_000, `[${seconds}s] 执行`)
  console.log(
    `[${seconds}s] 完成：txt=${done.result.txtCount} data_pose=${done.result.dataPoseCount} data_video=${done.result.dataVideoCount} group=${done.result.groupName}`,
  )
}

async function main() {
  const env = readEnv()
  if (!env.DATABASE_URL) fail('apps/api/.env 缺少 DATABASE_URL')
  const password = env.DEV_INITIAL_PASSWORD || '123456'
  const port = env.PORT || '3000'
  const baseUrl = `http://127.0.0.1:${port}`

  await cleanFixtureRows(env)
  const cookie = await login(baseUrl, password)
  for (const seconds of TARGET_SECONDS) {
    await cutWindowSeconds(baseUrl, cookie, seconds)
  }
  console.log('[done] 3/4/5 秒窗口切分全部完成')
}

main().catch((error) => {
  console.error(`[failed] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
