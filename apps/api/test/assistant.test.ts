/**
 * 模块：AI 问答浮窗后端接口测试（2027-01-02）
 * 职责：用本地模拟 OpenAI 兼容服务覆盖未登录/入参校验、成功调用与请求体/系统提示、上游错误脱敏、超时、未配置 503、频率限制与密钥不外泄；不访问真实外部 API、不产生费用。
 * 边界：使用本地临时 HTTP 模拟端点和临时账号/会话，不调用 seedDevAccounts、不改 role 持久权限；只删除自己创建的临时账号；不记录/打印真实密钥。
 * 关联：routes/assistant.ts、config/env.ts、app.ts；ADR-0024。
 */
import { randomUUID } from 'node:crypto'
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { createSessionToken, SESSION_COOKIE } from '../src/auth/session.ts'
import { loadEnv } from '../src/config/env.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'

type MockMode = 'ok' | 'error' | 'timeout'
interface CapturedRequest { url: string; authorizationPresent: boolean; body: Record<string, unknown> }

const prefix = `assistant_test_${randomUUID().replaceAll('-', '').slice(0, 10)}`
const passedKey = 'test-assistant-key-not-real'
let app: FastifyInstance
let server: Server
let mockUrl = ''
let mode: MockMode = 'ok'
const captured: CapturedRequest[] = []
const tempUserIds: string[] = []
const originalEnv: Record<string, string | undefined> = {}
let cookie = ''
let secondCookie = ''

const ENV_KEYS = [
  'ASSISTANT_LLM_BASE_URL',
  'ASSISTANT_LLM_API_KEY',
  'ASSISTANT_LLM_MODEL',
  'ASSISTANT_LLM_TIMEOUT_MS',
] as const

function handleMock(req: IncomingMessage, res: ServerResponse): void {
  const chunks: Buffer[] = []
  req.on('data', (chunk: Buffer) => chunks.push(chunk))
  req.on('end', () => {
    let body: Record<string, unknown> = {}
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> } catch { /* 记录空体 */ }
    captured.push({
      url: req.url ?? '',
      authorizationPresent: req.headers.authorization === `Bearer ${passedKey}`,
      body,
    })
    if (mode === 'timeout') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ model: 'mock-model', choices: [{ message: { content: '迟到的回答' } }] }))
        }
      }, 1500)
      return
    }
    if (mode === 'error') {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'mock upstream failed' }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ model: 'mock-model', choices: [{ message: { content: '这是本地模拟回答。' } }] }))
  })
}

function ask(question: unknown, useCookie = cookie) {
  return app.inject({
    method: 'POST',
    url: '/api/assistant/ask',
    headers: useCookie ? { cookie: useCookie } : {},
    payload: { question },
  })
}

async function createTempUser(suffix: string): Promise<{ userId: string; cookie: string }> {
  const role = await prisma.role.findUniqueOrThrow({ where: { roleCode: 'annotator' } })
  const user = await prisma.user.create({
    data: {
      username: `${prefix}_${suffix}`,
      displayName: `AI问答测试_${suffix}`,
      passwordHash: 'test-not-a-real-password-hash',
      roleId: role.roleId,
    },
    select: { userId: true },
  })
  tempUserIds.push(user.userId)
  return { userId: user.userId, cookie: `${SESSION_COOKIE}=${createSessionToken(user.userId, loadEnv().AUTH_SECRET)}` }
}

beforeAll(async () => {
  for (const key of ENV_KEYS) originalEnv[key] = process.env[key]
  server = createServer(handleMock)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  mockUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.ASSISTANT_LLM_BASE_URL = mockUrl
  process.env.ASSISTANT_LLM_API_KEY = passedKey
  process.env.ASSISTANT_LLM_MODEL = 'mock-model'
  process.env.ASSISTANT_LLM_TIMEOUT_MS = '1000'
  app = buildApp()
  await app.ready()
  cookie = (await createTempUser('main')).cookie
  secondCookie = (await createTempUser('rate')).cookie
})

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key]
    else process.env[key] = originalEnv[key]
  }
  if (tempUserIds.length > 0) await prisma.user.deleteMany({ where: { userId: { in: tempUserIds } } })
  await app.close()
  await disconnectDatabase()
})

describe('POST /api/assistant/ask 浮窗简单问答', () => {
  it('未登录 401，空问题/超长问题 400，且不发外部请求', async () => {
    const before = captured.length
    expect((await ask('你好', '')).statusCode).toBe(401)
    expect((await ask('   ')).statusCode).toBe(400)
    expect((await ask('x'.repeat(1001))).statusCode).toBe(400)
    expect(captured.length).toBe(before)
  })

  it('本地模拟 OpenAI 兼容端点成功：返回回答与模型，请求含系统提示、用户问题并只在服务端带认证', async () => {
    mode = 'ok'
    const res = await ask('五个人的结果不一致怎么办？')
    expect(res.statusCode).toBe(200)
    const body = res.json() as { answer: string; model: string }
    expect(body).toEqual({ answer: '这是本地模拟回答。', model: 'mock-model' })
    expect(JSON.stringify(res.json())).not.toContain(passedKey)
    const request = captured.at(-1)!
    expect(request.url).toBe('/chat/completions')
    expect(request.authorizationPresent).toBe(true)
    expect(request.body.model).toBe('mock-model')
    const messages = request.body.messages as Array<{ role: string; content: string }>
    expect(messages[0]).toMatchObject({ role: 'system' })
    expect(messages[0]?.content).toContain('尚未接入公司知识库')
    expect(messages[1]).toEqual({ role: 'user', content: '五个人的结果不一致怎么办？' })
  })

  it('上游 500 返回脱敏 502，不泄露密钥或上游错误体', async () => {
    mode = 'error'
    const res = await ask('上游失败会怎样')
    expect(res.statusCode).toBe(502)
    expect(res.json()).toMatchObject({ error: 'ASSISTANT_UPSTREAM' })
    expect(JSON.stringify(res.json())).not.toContain(passedKey)
    expect(JSON.stringify(res.json())).not.toContain('mock upstream failed')
  })

  it('上游超时返回 504，不返回伪造回答', async () => {
    mode = 'timeout'
    const res = await ask('请等一会儿')
    expect(res.statusCode).toBe(504)
    expect(res.json()).toMatchObject({ error: 'ASSISTANT_TIMEOUT' })
    mode = 'ok'
  })

  it('服务端没有 API key 时返回 503，不调用外部模型', async () => {
    const before = captured.length
    delete process.env.ASSISTANT_LLM_API_KEY
    const res = await ask('未配置时怎么办')
    expect(res.statusCode).toBe(503)
    expect(res.json()).toMatchObject({ error: 'ASSISTANT_NOT_CONFIGURED' })
    expect(captured.length).toBe(before)
    process.env.ASSISTANT_LLM_API_KEY = passedKey
  })

  it('同一账号超过每分钟 10 次后返回 429', async () => {
    mode = 'ok'
    for (let index = 0; index < 10; index += 1) {
      expect((await ask(`限流测试 ${index}`, secondCookie)).statusCode).toBe(200)
    }
    const limited = await ask('第十一个问题', secondCookie)
    expect(limited.statusCode).toBe(429)
    expect(limited.json()).toMatchObject({ error: 'ASSISTANT_RATE_LIMITED' })
  })
})
