/**
 * 模块：密码哈希与校验（T04 开发登录）
 * 职责：用 Node 内置 crypto.scrypt 生成带随机盐的密码哈希，并用 timingSafeEqual 校验登录密码。
 * 边界：只处理密码哈希格式（scrypt$salt$hash）；不负责会话、Cookie、用户查询或密码策略/有效期。
 * 关联：user.password_hash；开发登录方案（2026-12-22）。
 */
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>

const PREFIX = 'scrypt'
const SALT_BYTES = 16
const KEY_BYTES = 64

/** 生成 `scrypt$<saltHex>$<hashHex>` 格式的密码哈希；每个密码独立随机盐。 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES)
  const derived = await scrypt(password, salt, KEY_BYTES)
  return `${PREFIX}$${salt.toString('hex')}$${derived.toString('hex')}`
}

/** 校验明文密码与已保存哈希是否一致；格式不合法或校验异常一律返回 false。 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 3 || parts[0] !== PREFIX) return false
  const salt = Buffer.from(parts[1] ?? '', 'hex')
  const expected = Buffer.from(parts[2] ?? '', 'hex')
  if (salt.length === 0 || expected.length === 0) return false
  try {
    const actual = await scrypt(password, salt, expected.length)
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}
