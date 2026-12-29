/**
 * 模块：个人主页权限展示配置（个人主页第一版）
 * 职责：集中维护 role 表四项权限位的中文名与解释，供个人主页摘要和权限总览共用（只读展示）。
 * 边界：不修改 role/user 权限位，不发起请求；真正的访问控制仍由后端按权限位校验。
 * 关联：apps/api/prisma/schema.prisma（role）、stores/auth.ts、views/AppProfileView.vue、views/AppPermissionsView.vue。
 */
import type { AuthUser } from './stores/auth'

export type PermissionKey = keyof AuthUser['permissions']

export interface PermissionInfo {
  key: PermissionKey
  title: string
  description: string
}

export const PROFILE_PERMISSIONS: readonly PermissionInfo[] = [
  {
    key: 'canLabel',
    title: '标注数据',
    description: '进入标注工作台，查看待标数据并提交自己的标注结果。',
  },
  {
    key: 'canViewProgress',
    title: '查看标注进度',
    description: '查看标注员的任务完成进度；管理员默认只看到进度，不看到结果内容。',
  },
  {
    key: 'canViewOthersResults',
    title: '查看他人结果',
    description: '查看其他标注员的标注结果内容；普通管理员默认不具备。',
  },
  {
    key: 'canImportSplit',
    title: '数据导入与切分',
    description: '上传 CSV + 视频文件夹生成 2 秒切分计划，确认后输出 txt 并写入 data_pose / data_video；仅超管可用。',
  },
]
