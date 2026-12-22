/**
 * 模块：无状态登录会话（T04 开发登录）
 * 职责：签发/校验 HMAC-SHA256 签名的会话 token，并生成/解析 HttpOnly Cookie 头。
 * 边界：不查询数据库、不保存服务端会话表；无状态 Cookie 在过期前不能单独吊销（退出只清浏览器 Cookie）。7 天有效期。
 * 关联：AUTH_SECRET；开发登录方案（2026-12-22）；当前保持五表不新增 auth_session 表。
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

export const SESSION_COOKIE = 'nine_axis_session'
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7

export interface SessionPayload {
  sub: string
  iat: number
  exp: number
}

function sign(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('base64url')
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** 签发会话 token：`base64url(payload).hmacSignature`。 */
export function createSessionToken(userId: string, secret: string, now = Date.now()): string {
  const issuedAt = Math.floor(now / 1000)
  const payload: SessionPayload = { sub: userId, iat: issuedAt, exp: issuedAt + SESSION_TTL_SECONDS }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${sign(body, secret)}`
}

/** 校验签名、结构、过期时间；任何不合法或过期都返回 null。 */
export function verifySessionToken(token: string, secret: string, now = Date.now()): SessionPayload | null {
  const [body, signature] = token.split('.')
  if (!body || !signature) return null
  if (!safeEqual(signature, sign(body, secret))) return null
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<SessionPayload>
    if (typeof payload.sub !== 'string' || payload.sub.length === 0) return null
    if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') return null
    if (payload.exp <= Math.floor(now / 1000)) return null
    return { sub: payload.sub, iat: payload.iat, exp: payload.exp }
  } catch {
    return null
  }
}

/** 生成登录 Cookie：HttpOnly + SameSite=Lax + Path=/；开发环境走 http，不设置 Secure。 */
export function createSessionCookie(token: string, maxAge = SESSION_TTL_SECONDS): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`
}

/** 生成清除 Cookie 的 Set-Cookie 头。 */
export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
}

/** 从请求 Cookie 头中读取会话 token；Cookie 值只包含 base64url、点和签名，无需解码。 */
export function readSessionCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() === SESSION_COOKIE) {
      const value = part.slice(index + 1).trim()
      return value.length > 0 ? value : null
    }
  }
  return null
}
