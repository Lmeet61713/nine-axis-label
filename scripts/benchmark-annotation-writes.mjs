/**
 * 模块：标注写入 DB 层基准脚本（标注写入时机评估 · 2027-01-01）
 * 职责：在临时 data_video/data_pose 窗口上对比“逐窗单条事务写入”和“5 条批量事务写入”的 PostgreSQL 提交耗时（P50/P95/Max/总耗时），输出 JSON 供 docs/性能记录-标注写入.md 记录。
 * 边界：只在本地真实 PostgreSQL 上创建临时账号与 200 条临时窗口，结束后全部清理，不触碰真实 227 条窗口与已有标注；不调用 HTTP、不修改业务代码、不打印密码/Cookie。
 * 关联：apps/api/src/routes/pose-annotations.ts、docs/adr/ADR-0017、docs/性能记录-标注写入.md、scripts/README.md。
 */
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'

const requireFromApi = createRequire(new URL('../apps/api/package.json', import.meta.url))
const { Client } = requireFromApi('pg')

const WINDOWS = 200
const BATCH_SIZE = 5

function readDatabaseUrl() {
  const text = readFileSync(new URL('../apps/api/.env', import.meta.url), 'utf8')
  const line = text
    .split(/\r?\n/)
    .find((item) => item.trim().startsWith('DATABASE_URL='))
  if (!line) throw new Error('apps/api/.env 缺少 DATABASE_URL')
  return line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '')
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

function summarize(samples, label) {
  const sorted = [...samples].sort((a, b) => a - b)
  const total = samples.reduce((sum, value) => sum + value, 0)
  return {
    mode: label,
    transactions: samples.length,
    p50Ms: Math.round(percentile(sorted, 50) * 100) / 100,
    p95Ms: Math.round(percentile(sorted, 95) * 100) / 100,
    maxMs: Math.round((sorted[sorted.length - 1] ?? 0) * 100) / 100,
    totalMs: Math.round(total * 100) / 100,
    avgPerWindowMs: Math.round((total / WINDOWS) * 100) / 100,
    windows: WINDOWS,
  }
}

async function main() {
  const client = new Client({ connectionString: readDatabaseUrl() })
  await client.connect()
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const createdUserIds = []
  const createdVideoIds = []
  const txtIds = []

  try {
    const role = await client.query('SELECT role_id FROM role WHERE role_code = $1', ['annotator'])
    if (role.rows.length === 0) throw new Error('缺少 annotator 角色')

    async function createUser(tag) {
      const res = await client.query(
        `INSERT INTO "user" (username, password_hash, display_name, role_id, status)
         VALUES ($1, $2, $3, $4, 'active') RETURNING user_id`,
        [`bench_${tag}_${token}`, 'benchmark-not-a-real-hash', `bench_${tag}`, role.rows[0].role_id],
      )
      createdUserIds.push(res.rows[0].user_id)
      return res.rows[0].user_id
    }

    const singleUser = await createUser('single')
    const batchUser = await createUser('batch')

    for (let index = 0; index < WINDOWS; index += 1) {
      const video = await client.query(
        `INSERT INTO data_video (raw_video, start_seconds, end_seconds, file_path, url, pet_size, segment_seconds, materialized)
         VALUES ($1, $2, $3, $4, $5, 'large', 2, true) RETURNING video_id`,
        [
          `bench_${token}.mp4`,
          index * 2,
          index * 2 + 2,
          `C:\\bench\\${token}_${index}.mp4`,
          `file:///C:/bench/${token}_${index}.mp4`,
        ],
      )
      const videoId = video.rows[0].video_id
      createdVideoIds.push(videoId)
      const txtId = `bench_${token}_${index}`
      txtIds.push(txtId)
      await client.query(
        `INSERT INTO data_pose (txt_id, source_table, start_ms, end_ms, video_url, video_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [txtId, `bench_${token}.csv`, index * 2000, index * 2000 + 2000, `file:///C:/bench/${token}_${index}.mp4`, videoId],
      )
    }

    const singleInsert = `INSERT INTO annotation_result (data_id, labeler_1, labeler_1_at, labeler_1_user_id) VALUES ($1, $2, now(), $3)`
    const singleCounter = `INSERT INTO salary_counter (user_id, annotated_count, updated_at)
      VALUES ($1, 1, now())
      ON CONFLICT (user_id) DO UPDATE SET annotated_count = salary_counter.annotated_count + 1, updated_at = now()`

    async function runSingle(ids, userId, record) {
      const samples = []
      for (const txtId of ids) {
        const started = performance.now()
        await client.query('BEGIN')
        await client.query(singleInsert, [txtId, '站', userId])
        await client.query(singleCounter, [userId])
        await client.query('COMMIT')
        if (record) samples.push(performance.now() - started)
      }
      return samples
    }

    async function runBatch(ids, userId, record) {
      const samples = []
      for (let start = 0; start < ids.length; start += BATCH_SIZE) {
        const group = ids.slice(start, start + BATCH_SIZE)
        const values = []
        const params = []
        group.forEach((txtId, offset) => {
          params.push(txtId, '站')
          values.push(`($${offset * 2 + 1}, $${offset * 2 + 2}, now(), $${group.length * 2 + 1})`)
        })
        params.push(userId)
        const started = performance.now()
        await client.query('BEGIN')
        await client.query(
          `INSERT INTO annotation_result (data_id, labeler_1, labeler_1_at, labeler_1_user_id) VALUES ${values.join(', ')}`,
          params,
        )
        await client.query(
          `INSERT INTO salary_counter (user_id, annotated_count, updated_at)
           VALUES ($1, $2, now())
           ON CONFLICT (user_id) DO UPDATE SET annotated_count = salary_counter.annotated_count + $2, updated_at = now()`,
          [userId, group.length],
        )
        await client.query('COMMIT')
        if (record) samples.push(performance.now() - started)
      }
      return samples
    }

    async function reset(userId) {
      await client.query('DELETE FROM annotation_result WHERE data_id = ANY($1::text[])', [txtIds])
      await client.query('DELETE FROM salary_counter WHERE user_id = $1', [userId])
    }

    // 预热（不计入样本）后清理重置
    await runSingle(txtIds.slice(0, 20), singleUser, false)
    await reset(singleUser)
    await runBatch(txtIds.slice(0, 20), batchUser, false)
    await reset(batchUser)

    const singleSamples = await runSingle(txtIds, singleUser, true)
    await reset(singleUser)
    const batchSamples = await runBatch(txtIds, batchUser, true)

    console.log(
      JSON.stringify(
        {
          environment: {
            database: 'PostgreSQL 16.10 local trust (127.0.0.1:5432/nine_axis_label)',
            workload: `${WINDOWS} windows; single=1 window/transaction; batch=${BATCH_SIZE} windows/transaction`,
            note: '仅测数据库事务提交耗时，不含 HTTP/视频解码/前端交互；预热 20 窗后重置',
          },
          results: [summarize(singleSamples, '逐窗单条事务'), summarize(batchSamples, `批量 ${BATCH_SIZE} 条事务`)],
        },
        null,
        2,
      ),
    )
  } finally {
    try {
      await client.query('ROLLBACK').catch(() => undefined)
      if (txtIds.length > 0) {
        await client.query('DELETE FROM annotation_result WHERE data_id = ANY($1::text[])', [txtIds])
      }
      if (createdUserIds.length > 0) {
        await client.query('DELETE FROM salary_counter WHERE user_id = ANY($1::uuid[])', [createdUserIds])
      }
      if (txtIds.length > 0) {
        await client.query('DELETE FROM data_pose WHERE txt_id = ANY($1::text[])', [txtIds])
      }
      if (createdVideoIds.length > 0) {
        await client.query('DELETE FROM data_video WHERE video_id = ANY($1::int[])', [createdVideoIds])
      }
      if (createdUserIds.length > 0) {
        await client.query('DELETE FROM "user" WHERE user_id = ANY($1::uuid[])', [createdUserIds])
      }
    } catch (error) {
      console.error(`[cleanup failed] ${error instanceof Error ? error.message : String(error)}`)
    }
    await client.end()
  }
}

main().catch((error) => {
  console.error(`[benchmark failed] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
