/**
 * 模块：五表最小核心模型 + data_video 约束测试
 * 职责：验证 role / user / data_pose / annotation_result / salary_counter 五表与 data_video 媒体表存在、角色权限种子、关键 CHECK/唯一/FK 约束与结果+计数器事务行为。
 * 边界：不测登录/鉴权 API（尚未实现）；测试写入均显式回滚或清理，不在业务库残留数据。
 * 关联：docs/数据模型对齐.md；ADR-0008；迁移 20261222051833_core_minimal_5_tables。
 */
import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'

const suffix = () => randomUUID().replaceAll('-', '').slice(0, 12)
const HASH = 'test-hash-not-real'

function baseUser(username: string, roleId = 1) {
  return {
    username,
    passwordHash: HASH,
    displayName: '约束测试用户',
    roleId,
  }
}

async function cleanup(ids: { dataId?: string; userId?: string }) {
  if (ids.dataId) {
    const data = await prisma.dataPose.findUnique({ where: { txtId: ids.dataId }, select: { videoId: true } })
    await prisma.annotationResult.deleteMany({ where: { dataId: ids.dataId } })
    await prisma.dataPose.deleteMany({ where: { txtId: ids.dataId } })
    if (data) await prisma.dataVideo.deleteMany({ where: { videoId: data.videoId } })
  }
  if (ids.userId) {
    await prisma.salaryCounter.deleteMany({ where: { userId: ids.userId } })
    await prisma.user.deleteMany({ where: { userId: ids.userId } })
  }
}

async function createPoseData(input: {
  txtId: string
  sourceTable: string
  startMs: bigint
  endMs: bigint
  videoUrl: string
}) {
  const token = suffix()
  const video = await prisma.dataVideo.create({
    data: {
      rawVideo: `core_schema_${token}.mp4`,
      startSeconds: 0,
      endSeconds: 2,
      filePath: `test://core-schema/${token}.mp4`,
      url: `test://core-schema/${token}.mp4`,
      petSize: 'small',
      segmentSeconds: 2,
    },
  })
  return await prisma.dataPose.create({
    data: {
      ...input,
      videoId: video.videoId,
    },
  })
}

afterAll(async () => {
  await disconnectDatabase()
})

describe('五表最小核心模型', () => {
  it('当前为 role / user / data_pose / annotation_result / salary_counter 五表 + data_video 媒体表，旧 data 与旧六表不存在', async () => {
    const rows = await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
      ORDER BY tablename
    `
    expect(rows.map((row) => row.tablename)).toEqual([
      'admin_annotation_result',
      'annotation_result',
      'audio_result',
      'audit_log',
      'data_audio',
      'data_pose',
      'data_video',
      'pose_cluster',
      'role',
      'salary_counter',
      'user',
    ])
  })

  it('所有业务表、列与状态枚举都有非空中文备注（2027-01-02 数据字典）', async () => {
    const tables = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_description d ON d.objoid = c.oid AND d.objsubid = 0
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
        AND coalesce(btrim(d.description), '') = ''
    `
    expect(tables).toEqual([])
    const columns = await prisma.$queryRaw<Array<{ table_name: string; column_name: string }>>`
      SELECT c.relname AS table_name, a.attname AS column_name
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_description d ON d.objoid = c.oid AND d.objsubid = a.attnum
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
        AND a.attnum > 0 AND NOT a.attisdropped AND coalesce(btrim(d.description), '') = ''
      ORDER BY 1, 2
    `
    expect(columns).toEqual([])
    const enums = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT t.typname AS name FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      LEFT JOIN pg_description d ON d.objoid = t.oid AND d.classoid = 'pg_type'::regclass
      WHERE n.nspname = 'public' AND t.typtype = 'e' AND coalesce(btrim(d.description), '') = ''
    `
    expect(enums).toEqual([])
  })

  it('role 种子与权限矩阵正确（查看他人结果为一级权限且管理员默认开启，其余二级权限仅超管，vision_data 默认开启）', async () => {
    const roles = await prisma.role.findMany({ orderBy: { roleId: 'asc' } })
    expect(roles).toEqual([
      {
        roleId: 1,
        roleCode: 'annotator',
        roleName: '标注员',
        canLabel: true,
        canViewProgress: false,
        canViewOthersResults: false,
        canImportSplit: false,
        visionData: true,
        canHandleConfuse: false,
        canExportData: false,
        canManageUsers: false,
      },
      {
        roleId: 2,
        roleCode: 'admin',
        roleName: '管理员',
        canLabel: true,
        canViewProgress: false,
        canViewOthersResults: true,
        canImportSplit: false,
        visionData: true,
        canHandleConfuse: true,
        canExportData: false,
        canManageUsers: false,
      },
      {
        roleId: 3,
        roleCode: 'super_admin',
        roleName: '超级管理员',
        canLabel: true,
        canViewProgress: true,
        canViewOthersResults: true,
        canImportSplit: true,
        visionData: true,
        canHandleConfuse: true,
        canExportData: true,
        canManageUsers: true,
      },
    ])
  })

  it('annotation_result 已扩展 labeler_1..5 结果列与时间列，旧 label/annotator_id 可空且 data_id 仍唯一', async () => {
    const columns = await prisma.$queryRaw<Array<{ column_name: string; is_nullable: string }>>`
      SELECT column_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'annotation_result'
      ORDER BY ordinal_position
    `
    const byName = new Map(columns.map((column) => [column.column_name, column.is_nullable]))
    for (const name of [
      'labeler_1',
      'labeler_2',
      'labeler_3',
      'labeler_4',
      'labeler_5',
      'labeler_1_at',
      'labeler_2_at',
      'labeler_3_at',
      'labeler_4_at',
      'labeler_5_at',
      'labeler_1_user_id',
      'labeler_2_user_id',
      'labeler_3_user_id',
      'labeler_4_user_id',
      'labeler_5_user_id',
      'confuse_at',
      'labeler_1_updated_at',
      'labeler_2_updated_at',
      'labeler_3_updated_at',
      'labeler_4_updated_at',
      'labeler_5_updated_at',
    ]) {
      expect(byName.get(name)).toBe('YES')
    }
    expect(byName.get('is_confuse')).toBe('NO')
    expect(byName.get('annotator_id')).toBe('YES')
    expect(byName.get('label')).toBe('YES')
    const uniqueIndexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'annotation_result' AND indexdef LIKE 'CREATE UNIQUE INDEX%'
    `
    expect(uniqueIndexes.map((row) => row.indexname)).toContain('annotation_result_data_id_key')
  })

  it('用户名大小写不敏感唯一：第二个仅大小写不同的用户被拒绝并整体回滚', async () => {
    const username = `Case_${suffix()}`
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.user.create({ data: baseUser(username) })
        await tx.user.create({ data: baseUser(username.toLowerCase()) })
      }),
    ).rejects.toThrow()

    const remaining = await prisma.user.count({ where: { username: { in: [username, username.toLowerCase()] } } })
    expect(remaining).toBe(0)
  })

  it('用户必须属于合法角色；非空白 CHECK 生效', async () => {
    const badRoleName = `NoRole_${suffix()}`
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.user.create({ data: baseUser(badRoleName, 999) })
      }),
    ).rejects.toThrow()

    const blankName = `Blank_${suffix()}`
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.user.create({ data: { ...baseUser(blankName), displayName: '   ' } })
      }),
    ).rejects.toThrow()

    const remaining = await prisma.user.count({ where: { username: { in: [badRoleName, blankName] } } })
    expect(remaining).toBe(0)
  })

  it('data_pose 必须是合法时间段且 source_table / video_url 非空白', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const token = suffix()
        const video = await tx.dataVideo.create({
          data: {
            rawVideo: `schema_bad_${token}.mp4`,
            startSeconds: 0,
            endSeconds: 2,
            filePath: `test://core-schema/${token}.mp4`,
            url: `test://core-schema/${token}.mp4`,
            petSize: 'small',
            segmentSeconds: 2,
          },
        })
        await tx.dataPose.create({
          data: {
            txtId: `bad_range_${suffix()}`,
            sourceTable: 'src',
            startMs: BigInt(2000),
            endMs: BigInt(2000),
            videoUrl: 'file:///tmp/a.mp4',
            videoId: video.videoId,
          },
        })
      }),
    ).rejects.toThrow()

    await expect(
      prisma.$transaction(async (tx) => {
        const token = suffix()
        const video = await tx.dataVideo.create({
          data: {
            rawVideo: `schema_blank_${token}.mp4`,
            startSeconds: 0,
            endSeconds: 2,
            filePath: `test://core-schema/${token}.mp4`,
            url: `test://core-schema/${token}.mp4`,
            petSize: 'small',
            segmentSeconds: 2,
          },
        })
        await tx.dataPose.create({
          data: {
            txtId: `blank_${suffix()}`,
            sourceTable: '   ',
            startMs: BigInt(0),
            endMs: BigInt(2000),
            videoUrl: 'file:///tmp/a.mp4',
            videoId: video.videoId,
          },
        })
      }),
    ).rejects.toThrow()
  })

  it('annotation_result：同一 data_pose 只能有一条结果，label 非空', async () => {
    const dataId = `dup_${suffix()}`
    const username = `DupUser_${suffix()}`
    await expect(
      prisma.$transaction(async (tx) => {
        const token = suffix()
        const video = await tx.dataVideo.create({
          data: {
            rawVideo: `schema_annot_${token}.mp4`,
            startSeconds: 0,
            endSeconds: 2,
            filePath: `test://core-schema/${token}.mp4`,
            url: `test://core-schema/${token}.mp4`,
            petSize: 'small',
            segmentSeconds: 2,
          },
        })
        await tx.dataPose.create({
          data: {
            txtId: dataId,
            sourceTable: 'source_a',
            startMs: BigInt(0),
            endMs: BigInt(2000),
            videoUrl: 'file:///tmp/a.mp4',
            videoId: video.videoId,
          },
        })
        const user = await tx.user.create({ data: baseUser(username) })
        await tx.annotationResult.create({ data: { dataId, annotatorId: user.userId, label: '趴' } })
        await tx.annotationResult.create({ data: { dataId, annotatorId: user.userId, label: '坐' } })
      }),
    ).rejects.toThrow()

    const dataCount = await prisma.dataPose.count({ where: { txtId: dataId } })
    const userCount = await prisma.user.count({ where: { username } })
    expect(dataCount).toBe(0)
    expect(userCount).toBe(0)

    const blankDataId = `blanklabel_${suffix()}`
    const blankUser = `BlankLabel_${suffix()}`
    await expect(
      prisma.$transaction(async (tx) => {
        const token = suffix()
        const video = await tx.dataVideo.create({
          data: {
            rawVideo: `schema_blank_label_${token}.mp4`,
            startSeconds: 0,
            endSeconds: 2,
            filePath: `test://core-schema/${token}.mp4`,
            url: `test://core-schema/${token}.mp4`,
            petSize: 'small',
            segmentSeconds: 2,
          },
        })
        await tx.dataPose.create({
          data: {
            txtId: blankDataId,
            sourceTable: 'source_blank',
            startMs: BigInt(0),
            endMs: BigInt(2000),
            videoUrl: 'file:///tmp/blank.mp4',
            videoId: video.videoId,
          },
        })
        await tx.annotationResult.create({
          data: { dataId: blankDataId, annotatorId: randomUUID(), label: '   ' },
        })
      }),
    ).rejects.toThrow()
  })

  it('salary_counter 不能为负；无结果时无计数记录', async () => {
    const username = `Neg_${suffix()}`
    await expect(
      prisma.$transaction(async (tx) => {
        const user = await tx.user.create({ data: baseUser(username) })
        await tx.salaryCounter.create({ data: { userId: user.userId, annotatedCount: -1 } })
      }),
    ).rejects.toThrow()

    expect(await prisma.user.count({ where: { username } })).toBe(0)
  })

  it('完成标注事务：插入结果并 +1；重复结果失败时不重复计数；清理后无残留', async () => {
    const dataId = `count_${suffix()}`
    const username = `CountUser_${suffix()}`
    let userId: string | undefined

    try {
      const data = await createPoseData({
        txtId: dataId,
        sourceTable: 'source_b',
        startMs: BigInt(1000),
        endMs: BigInt(3000),
        videoUrl: 'file:///tmp/b.mp4',
      })
      const user = await prisma.user.create({ data: baseUser(username) })
      userId = user.userId

      await prisma.$transaction(async (tx) => {
        await tx.annotationResult.create({
          data: { dataId: data.txtId, annotatorId: user.userId },
        })
        await tx.salaryCounter.upsert({
          where: { userId: user.userId },
          create: { userId: user.userId, annotatedCount: 1 },
          update: { annotatedCount: { increment: 1 } },
        })
      })

      await expect(
        prisma.$transaction(async (tx) => {
          await tx.annotationResult.create({
            data: { dataId: data.txtId, annotatorId: user.userId },
          })
          await tx.salaryCounter.upsert({
            where: { userId: user.userId },
            create: { userId: user.userId, annotatedCount: 1 },
            update: { annotatedCount: { increment: 1 } },
          })
        }),
      ).rejects.toThrow()

      const result = await prisma.annotationResult.findUnique({ where: { dataId: data.txtId } })
      const counter = await prisma.salaryCounter.findUnique({ where: { userId: user.userId } })
      expect(result?.label).toBeNull()
      expect(result?.annotatorId).toBe(user.userId)
      expect(counter?.annotatedCount).toBe(1)
    } finally {
      await cleanup({ dataId, userId })
    }

    expect(await prisma.dataPose.count({ where: { txtId: dataId } })).toBe(0)
    expect(await prisma.user.count({ where: { username } })).toBe(0)
  })

  it('更新已有标注结果不会再次计数（salary_counter 由应用事务维护）', async () => {
    const dataId = `update_${suffix()}`
    const username = `UpdateUser_${suffix()}`
    let userId: string | undefined

    try {
      const data = await createPoseData({
        txtId: dataId,
        sourceTable: 'source_c',
        startMs: BigInt(0),
        endMs: BigInt(2000),
        videoUrl: 'file:///tmp/c.mp4',
      })
      const user = await prisma.user.create({ data: baseUser(username) })
      userId = user.userId

      await prisma.$transaction(async (tx) => {
        await tx.annotationResult.create({
          data: { dataId: data.txtId, annotatorId: user.userId, label: '趴' },
        })
        await tx.salaryCounter.upsert({
          where: { userId: user.userId },
          create: { userId: user.userId, annotatedCount: 1 },
          update: { annotatedCount: { increment: 1 } },
        })
      })

      await prisma.annotationResult.update({
        where: { dataId: data.txtId },
        data: { label: '坐' },
      })

      const counter = await prisma.salaryCounter.findUnique({ where: { userId: user.userId } })
      expect(counter?.annotatedCount).toBe(1)
    } finally {
      await cleanup({ dataId, userId })
    }
  })
})
