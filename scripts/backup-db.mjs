/**
 * 模块：数据库自动逻辑备份脚本（定时备份与恢复演练 · 2027-01-02）
 * 职责：读取 DATABASE_URL（环境变量优先，其次 apps/api/.env，绝不打印其值），调用 pg_dump -Fc 生成整库自定义格式备份；写入同名 .sha256 sidecar；用 pg_restore -l 校验归档可读与核心表；成功后按保留天数清理 automatic 目录下过期的自动备份及 sidecar。
 * 边界：只读业务库、只写备份目录；不创建/修改数据库表、不写业务数据、不注册计划任务、不做异地/加密；只清理文件名严格匹配 nine_axis_label-auto-<YYYYMMDD-HHmmss>.dump(.sha256) 的过期文件，不触碰手工/迁移前备份、其他标签备份与其他文件。
 * 关联：docs/guides/数据备份与恢复.md、docs/adr/ADR-0023、scripts/README.md、runtime-data/backups/。
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { constants as fsConstants, copyFileSync, createReadStream, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const ENV_PATH = resolve(REPO_ROOT, 'apps/api/.env')
const DEFAULT_OUT_DIR = resolve(REPO_ROOT, 'runtime-data/backups/automatic')
const DEFAULT_RETENTION_DAYS = 14
const DEFAULT_LABEL = 'auto'
const DAY_MS = 24 * 60 * 60 * 1000
const CORE_TABLES = [
  '_prisma_migrations',
  'admin_annotation_result',
  'annotation_result',
  'audit_log',
  'data_pose',
  'data_video',
  'role',
  'salary_counter',
  'user',
]
const AUTO_DUMP_PATTERN = /^nine_axis_label-auto-(\d{8}-\d{6})\.dump$/
const AUTO_SHA_PATTERN = /^nine_axis_label-auto-(\d{8}-\d{6})\.dump\.sha256$/
const LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/

// 用于错误输出脱敏；只在当前进程内保留，不写盘、不打印。
const redactionSecrets = new Set()

function formatStamp(date) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function parseStamp(text) {
  const match = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(text)
  if (!match) return null
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  )
  // 拒绝 2 月 30 日、25 点等会被 Date 自动进位的非法时间戳。
  return formatStamp(date) === text ? date : null
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`
}

function formatDuration(ms) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`
}

function sanitizeOutput(text) {
  let output = String(text ?? '')
  for (const secret of redactionSecrets) {
    if (secret) output = output.split(secret).join('[REDACTED]')
  }
  output = output.replace(/postgres(?:ql)?:\/\/[^\s"'`<>]+/gi, 'postgresql://[REDACTED]')
  output = output.replace(/((?:password|pgpassword)\s*[=:]\s*)([^\s;,'"]+)/gi, '$1[REDACTED]')
  output = output.replace(/(:\/\/[^/\s:@]+):([^@\s]+)@/g, '$1:[REDACTED]@')
  return output.trim()
}

function log(message) {
  process.stdout.write(`[backup] ${message}\n`)
}

function printUsage(stream = process.stdout) {
  stream.write(
    [
      '用法: node scripts/backup-db.mjs [选项]',
      '',
      '整库逻辑备份（pg_dump -Fc）到备份目录，生成 .sha256 并用 pg_restore -l 校验；',
      '成功后按保留天数清理 automatic 命名规则的过期自动备份。',
      '',
      '选项:',
      `  --out-dir <dir>        输出目录（默认 runtime-data/backups/automatic；相对路径按当前目录解析）`,
      `  --retention-days <天>  自动备份保留天数（默认 ${DEFAULT_RETENTION_DAYS}，须为正整数；只清理 auto 命名文件）`,
      '  --no-prune             本次不清理过期自动备份',
      `  --label <标签>         文件名标签（默认 ${DEFAULT_LABEL}；非 auto 标签不会被自动清理）`,
      '  --pg-dump <path>       pg_dump 路径（默认 $PG_DUMP，其次 tools/postgres/bin/pg_dump(.exe)，最后 PATH）',
      '  --pg-restore <path>    pg_restore 路径（默认 $PG_RESTORE，其次与 pg_dump 同目录，最后 PATH）',
      '  -h, --help             显示本帮助',
      '',
      '连接串来源: 环境变量 DATABASE_URL，否则读取 apps/api/.env 的 DATABASE_URL；任何日志都不会输出连接串或口令。',
      '命名规则: nine_axis_label-<label>-<YYYYMMDD-HHmmss>.dump（本地时间）及同名 .dump.sha256。',
    ].join('\n') + '\n',
  )
}

function parsePositiveInteger(value, optionName, max = 3650) {
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`${optionName} 必须是正整数`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed > max) throw new Error(`${optionName} 超出合理范围（1-${max}）`)
  return parsed
}

function parseArgs(argv) {
  const options = {
    outDir: DEFAULT_OUT_DIR,
    retentionDays: DEFAULT_RETENTION_DAYS,
    noPrune: false,
    label: DEFAULT_LABEL,
    pgDump: null,
    pgRestore: null,
    help: false,
  }
  const valueOptions = new Set(['--out-dir', '--retention-days', '--label', '--pg-dump', '--pg-restore'])
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '-h' || arg === '--help') {
      options.help = true
      continue
    }
    if (arg === '--no-prune') {
      options.noPrune = true
      continue
    }
    let name = arg
    let value
    const equalsIndex = arg.indexOf('=')
    if (arg.startsWith('--') && equalsIndex > 0) {
      name = arg.slice(0, equalsIndex)
      value = arg.slice(equalsIndex + 1)
    }
    if (!valueOptions.has(name)) throw new Error(`未知参数: ${arg}`)
    if (value === undefined) {
      value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`${name} 缺少参数值`)
      index += 1
    }
    if (value === '') throw new Error(`${name} 不能为空`)
    if (name === '--out-dir') options.outDir = resolve(process.cwd(), value)
    else if (name === '--retention-days') options.retentionDays = parsePositiveInteger(value, '--retention-days')
    else if (name === '--label') {
      if (!LABEL_PATTERN.test(value)) throw new Error('--label 只允许字母、数字、点、下划线和连字符，且以字母或数字开头（最长 41 字符）')
      options.label = value
    } else if (name === '--pg-dump') options.pgDump = value
    else if (name === '--pg-restore') options.pgRestore = value
  }
  return options
}

function readKeyFromEnvText(text, key) {
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const line = trimmed.startsWith('export ') ? trimmed.slice('export '.length).trim() : trimmed
    const equalsIndex = line.indexOf('=')
    if (equalsIndex < 0 || line.slice(0, equalsIndex).trim() !== key) continue
    let value = line.slice(equalsIndex + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    return value
  }
  return undefined
}

function readDatabaseUrl() {
  const fromEnvironment = process.env.DATABASE_URL?.trim()
  if (fromEnvironment) return fromEnvironment
  let text = ''
  try {
    text = readFileSync(ENV_PATH, 'utf8')
  } catch {
    throw new Error('未找到 DATABASE_URL：环境变量未设置，且无法读取 apps/api/.env')
  }
  const fromFile = readKeyFromEnvText(text, 'DATABASE_URL')
  if (!fromFile) throw new Error('未找到 DATABASE_URL：apps/api/.env 中未配置')
  return fromFile
}

function safeDecode(text, what) {
  try {
    return decodeURIComponent(text)
  } catch {
    throw new Error(`DATABASE_URL 中的${what}包含无效转义`)
  }
}

// 把 DATABASE_URL 拆成 libpq 的 PG* 环境变量，避免把连接串放进 pg_dump/pg_restore 命令行或日志。
function buildPgEnv(rawUrl) {
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('DATABASE_URL 不是有效的连接 URL')
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL 必须使用 postgres:// 或 postgresql:// 协议')
  }
  redactionSecrets.add(rawUrl)
  if (url.password) {
    redactionSecrets.add(url.password)
    try {
      const decoded = decodeURIComponent(url.password)
      if (decoded.length >= 3) redactionSecrets.add(decoded)
    } catch {
      // 密码无法解码时不阻塞；原始 URL 和原始密码仍会被脱敏。
    }
  }

  const env = { ...process.env }
  const query = new Map()
  for (const [key, value] of url.searchParams) query.set(key.toLowerCase(), value)
  const host = query.get('host') || url.hostname
  if (host) env.PGHOST = host.replace(/^\[|\]$/g, '')
  if (url.port) env.PGPORT = url.port
  if (url.username) env.PGUSER = safeDecode(url.username, '用户名')
  if (url.password) env.PGPASSWORD = safeDecode(url.password, '口令')
  const database = query.get('dbname') || (url.pathname && url.pathname !== '/' ? safeDecode(url.pathname.slice(1), '数据库名') : '')
  if (database) env.PGDATABASE = database
  const passthrough = {
    sslmode: 'PGSSLMODE',
    sslrootcert: 'PGSSLROOTCERT',
    sslcert: 'PGSSLCERT',
    sslkey: 'PGSSLKEY',
    connect_timeout: 'PGCONNECT_TIMEOUT',
    application_name: 'PGAPPNAME',
    options: 'PGOPTIONS',
    target_session_attrs: 'PGTARGETSESSIONATTRS',
  }
  for (const [key, value] of query) {
    const mapped = passthrough[key]
    if (mapped && value !== '') env[mapped] = value
  }
  // 忽略 ?schema=public 等 Prisma 专用参数，pg_dump/pg_restore 不接受它们。
  return env
}

function executableName(base) {
  return process.platform === 'win32' ? `${base}.exe` : base
}

function isFile(filePath) {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function resolvePgDump(options) {
  const explicit = options.pgDump ?? process.env.PG_DUMP?.trim()
  if (explicit) {
    const candidate = resolve(process.cwd(), explicit)
    if (!isFile(candidate)) throw new Error(`指定的 pg_dump 不存在: ${candidate}`)
    return candidate
  }
  const bundled = resolve(REPO_ROOT, 'tools/postgres/bin', executableName('pg_dump'))
  if (isFile(bundled)) return bundled
  return executableName('pg_dump')
}

function resolvePgRestore(options, pgDump) {
  const explicit = options.pgRestore ?? process.env.PG_RESTORE?.trim()
  if (explicit) {
    const candidate = resolve(process.cwd(), explicit)
    if (!isFile(candidate)) throw new Error(`指定的 pg_restore 不存在: ${candidate}`)
    return candidate
  }
  if (isAbsolute(pgDump) && isFile(pgDump)) {
    const sibling = join(dirname(pgDump), executableName('pg_restore'))
    if (isFile(sibling)) return sibling
  }
  const bundled = resolve(REPO_ROOT, 'tools/postgres/bin', executableName('pg_restore'))
  if (isFile(bundled)) return bundled
  return executableName('pg_restore')
}

function runProcess(command, args, options) {
  const { env = process.env, label } = options
  const result = spawnSync(command, args, {
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  })
  if (result.error) {
    if (result.error.code === 'ENOENT') {
      throw new Error(`无法执行 ${label}（未找到可执行文件）；可用 --pg-dump/--pg-restore 或 PG_DUMP/PG_RESTORE 指定路径`)
    }
    throw new Error(`${label} 启动失败: ${sanitizeOutput(result.error.message)}`)
  }
  if (result.status !== 0) {
    const detail = sanitizeOutput(result.stderr || result.stdout || '').slice(0, 600)
    const exit = result.status ?? result.signal ?? 'unknown'
    throw new Error(`${label} 失败（退出码 ${exit}）${detail ? `: ${detail}` : ''}`)
  }
  return result
}

function sha256File(filePath) {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('error', rejectPromise)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolvePromise(hash.digest('hex')))
  })
}

function verifyArchive(pgRestore, dumpPath) {
  const result = runProcess(pgRestore, ['-l', dumpPath], { label: 'pg_restore -l 校验' })
  const tocEntries = []
  const tables = new Set()
  for (const line of result.stdout.split(/\r?\n/)) {
    if (/^\d+;/.test(line)) tocEntries.push(line)
    const match = /^\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+([^\s]+)/.exec(line)
    if (match) tables.add(match[1].replace(/^"|"$/g, '').replace(/""/g, '"'))
  }
  if (tocEntries.length === 0) throw new Error('pg_restore -l 未返回任何 TOC 条目')
  const missing = CORE_TABLES.filter((name) => !tables.has(name))
  if (missing.length > 0) {
    throw new Error(`归档缺少核心业务表: ${missing.join(', ')}（未生成正式备份；若确为全新空库请先完成迁移）`)
  }
  return { entryCount: tocEntries.length, tableCount: tables.size, coreCount: CORE_TABLES.length - missing.length, coreTotal: CORE_TABLES.length }
}

// 同目录先写隐藏临时文件，校验通过后再以“不覆盖”方式发布；优先硬链接，文件系统不支持时退回 COPYFILE_EXCL。
function publishFileNoClobber(sourcePath, destinationPath, displayName) {
  if (existsSync(destinationPath)) throw new Error(`目标文件已存在，拒绝覆盖: ${displayName}`)
  try {
    linkSync(sourcePath, destinationPath)
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`目标文件已存在，拒绝覆盖: ${displayName}`)
    try {
      copyFileSync(sourcePath, destinationPath, fsConstants.COPYFILE_EXCL)
    } catch (copyError) {
      if (copyError.code === 'EEXIST') throw new Error(`目标文件已存在，拒绝覆盖: ${displayName}`)
      try {
        unlinkSync(destinationPath)
      } catch {
        // 目标可能尚未创建；仅尽力清理本次可能产生的残留。
      }
      throw new Error(`写入 ${displayName} 失败: ${copyError.message}`)
    }
  }
  try {
    unlinkSync(sourcePath)
  } catch {
    // 临时文件清理失败不影响已发布文件；下次运行不会被当作自动备份清理。
  }
}

function pruneAutomaticBackups(outDir, retentionDays, now, currentDumpName) {
  const summary = { removed: [], warnings: [] }
  let entries
  try {
    entries = readdirSync(outDir, { withFileTypes: true })
  } catch (error) {
    summary.warnings.push(`无法读取输出目录，跳过清理: ${error.message}`)
    return summary
  }
  const regularNames = new Set()
  const autoDumps = []
  const autoSidecars = []
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue
    regularNames.add(entry.name)
    const dumpMatch = AUTO_DUMP_PATTERN.exec(entry.name)
    const sidecarMatch = AUTO_SHA_PATTERN.exec(entry.name)
    if (!dumpMatch && !sidecarMatch) continue
    const stamp = (dumpMatch ?? sidecarMatch)[1]
    const date = parseStamp(stamp)
    if (!date) continue
    if (dumpMatch) autoDumps.push({ name: entry.name, date })
    else autoSidecars.push({ name: entry.name, dumpName: entry.name.slice(0, -'.sha256'.length), date })
  }
  const cutoff = now.getTime() - retentionDays * DAY_MS
  const oldDumps = autoDumps.filter((item) => item.name !== currentDumpName && item.date.getTime() < cutoff)
  for (const item of oldDumps) {
    const sidecarName = `${item.name}.sha256`
    try {
      unlinkSync(join(outDir, item.name))
      summary.removed.push(item.name)
      if (regularNames.has(sidecarName)) {
        try {
          unlinkSync(join(outDir, sidecarName))
          summary.removed.push(sidecarName)
        } catch (error) {
          summary.warnings.push(`删除 ${sidecarName} 失败: ${error.message}`)
        }
      }
    } catch (error) {
      // 备份文件删除失败时保留其 sidecar，避免留下无校验信息的半套备份。
      summary.warnings.push(`删除 ${item.name} 失败: ${error.message}`)
    }
  }
  // 仅清理“对应 dump 已不存在”的过期自动 sidecar；对应 dump 仍在时交给上面的成对清理逻辑。
  const orphanOldSidecars = autoSidecars.filter((item) => item.date.getTime() < cutoff && !regularNames.has(item.dumpName))
  for (const item of orphanOldSidecars) {
    try {
      unlinkSync(join(outDir, item.name))
      summary.removed.push(item.name)
    } catch (error) {
      summary.warnings.push(`删除 ${item.name} 失败: ${error.message}`)
    }
  }
  return summary
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`[backup] 参数错误: ${error.message}\n`)
    printUsage(process.stderr)
    process.exitCode = 2
    return
  }
  if (options.help) {
    printUsage(process.stdout)
    return
  }

  const startedAt = performance.now()
  const now = new Date()
  const stamp = formatStamp(now)
  const fileName = `nine_axis_label-${options.label}-${stamp}.dump`
  const shaName = `${fileName}.sha256`
  const finalDumpPath = join(options.outDir, fileName)
  const finalShaPath = join(options.outDir, shaName)
  let tempDumpPath = null
  let tempShaPath = null

  try {
    const databaseUrl = readDatabaseUrl()
    const pgEnv = buildPgEnv(databaseUrl)
    const pgDump = resolvePgDump(options)
    const pgRestore = resolvePgRestore(options, pgDump)

    mkdirSync(options.outDir, { recursive: true })
    if (existsSync(finalDumpPath) || existsSync(finalShaPath)) {
      throw new Error(`目标备份文件已存在，拒绝覆盖: ${fileName}`)
    }
    const nonce = randomBytes(4).toString('hex')
    tempDumpPath = join(options.outDir, `.${fileName}.${process.pid}.${nonce}.part`)
    tempShaPath = join(options.outDir, `.${shaName}.${process.pid}.${nonce}.part`)

    log(`开始: ${fileName}`)
    const dumpStartedAt = performance.now()
    const dumpResult = runProcess(pgDump, ['--format=custom', `--file=${tempDumpPath}`, '--no-password'], {
      env: pgEnv,
      label: 'pg_dump',
    })
    const dumpMs = performance.now() - dumpStartedAt
    if (dumpResult.stderr.trim()) log(`pg_dump 提示: ${sanitizeOutput(dumpResult.stderr).slice(0, 300)}`)

    let dumpStat
    try {
      dumpStat = statSync(tempDumpPath)
    } catch {
      throw new Error('pg_dump 未生成备份文件')
    }
    if (!dumpStat.isFile() || dumpStat.size <= 0) throw new Error('pg_dump 输出为空或不是常规文件')

    const hash = await sha256File(tempDumpPath)
    const verifyStartedAt = performance.now()
    const toc = verifyArchive(pgRestore, tempDumpPath)
    const verifyMs = performance.now() - verifyStartedAt
    writeFileSync(tempShaPath, `${hash}  ${fileName}\n`, { encoding: 'utf8', flag: 'wx' })

    let publishedDump = false
    let publishedSha = false
    try {
      publishFileNoClobber(tempDumpPath, finalDumpPath, fileName)
      publishedDump = true
      publishFileNoClobber(tempShaPath, finalShaPath, shaName)
      publishedSha = true
    } catch (error) {
      if (publishedDump) {
        try {
          unlinkSync(finalDumpPath)
        } catch {
          // 回滚失败时保留现场，由调用方根据错误信息排查。
        }
      }
      if (publishedSha) {
        try {
          unlinkSync(finalShaPath)
        } catch {
          // 同上。
        }
      }
      throw error
    }

    log(
      `完成: ${fileName} | 大小: ${formatBytes(dumpStat.size)} (${dumpStat.size} 字节) | pg_dump 耗时: ${formatDuration(dumpMs)} | ` +
        `校验: SHA-256 ${hash}；pg_restore -l 可读（TOC ${toc.entryCount} 项，表 ${toc.tableCount} 张，核心表 ${toc.coreCount}/${toc.coreTotal}），校验耗时 ${formatDuration(verifyMs)}`,
    )

    if (options.noPrune) {
      log('保留策略: 已跳过清理（--no-prune）')
    } else {
      const pruneSummary = pruneAutomaticBackups(options.outDir, options.retentionDays, new Date(), fileName)
      if (pruneSummary.removed.length === 0) {
        log(`保留策略: 保留 ${options.retentionDays} 天；无过期自动备份需要清理`)
      } else {
        log(`保留策略: 保留 ${options.retentionDays} 天；已清理过期自动备份 ${pruneSummary.removed.length} 个: ${pruneSummary.removed.join(', ')}`)
      }
      for (const warning of pruneSummary.warnings) process.stderr.write(`[backup] 警告: ${sanitizeOutput(warning)}\n`)
    }

    log(`全部完成，总耗时 ${formatDuration(performance.now() - startedAt)}`)
  } catch (error) {
    process.stderr.write(`[backup] 失败: ${sanitizeOutput(error instanceof Error ? error.message : String(error))}\n`)
    process.exitCode = 1
  } finally {
    for (const tempPath of [tempDumpPath, tempShaPath]) {
      if (!tempPath) continue
      try {
        if (existsSync(tempPath)) unlinkSync(tempPath)
      } catch {
        // 临时文件清理失败不覆盖主错误；隐藏 .part 不会被自动清理逻辑误删。
      }
    }
  }
}

await main()
