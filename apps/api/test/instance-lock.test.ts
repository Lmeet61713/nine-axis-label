/**
 * 模块：API 单实例锁集成测试（CSV 切分可靠性 · 2027-01-02）
 * 职责：验证同一锁名只有一个连接可持有；释放后可重新获取；拿不到在超时后以 API_INSTANCE_LOCKED 拒绝。
 * 边界：连接本地 PostgreSQL 并使用唯一测试锁名，不占生产 API 锁名、不写业务表、不调用 seedDevAccounts、不启动服务。
 * 关联：apps/api/src/db/instanceLock.ts、apps/api/src/server.ts、ADR-0021。
 */
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireApiInstanceLock, type ApiInstanceLock } from '../src/db/instanceLock.ts'

const held: ApiInstanceLock[] = []

afterEach(async () => {
  while (held.length > 0) {
    await held.pop()?.release()
  }
})

describe('API 单实例会话锁', () => {
  it('第二把同名锁拿不到时明确拒绝，释放后可再次获取', async () => {
    const lockName = `nine-axis-label:test-api-instance:${randomUUID()}`
    const first = await acquireApiInstanceLock({ lockName, timeoutMs: 2_000, retryMs: 50 })
    held.push(first)
    expect(first.isHeld()).toBe(true)

    await expect(
      acquireApiInstanceLock({ lockName, timeoutMs: 400, retryMs: 50 }),
    ).rejects.toMatchObject({ code: 'API_INSTANCE_LOCKED' })

    await first.release()
    expect(first.isHeld()).toBe(false)
    held.splice(held.indexOf(first), 1)

    const again = await acquireApiInstanceLock({ lockName, timeoutMs: 2_000, retryMs: 50 })
    held.push(again)
    expect(again.isHeld()).toBe(true)
  })
})
