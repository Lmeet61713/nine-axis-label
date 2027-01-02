/**
 * 模块：个人主页与权限总览的权限配置（权限分级 · 2026-12-31；查看他人结果调整为一级权限 · 2027-01-02）
 * 职责：集中维护 role 表权限位的中文名、备注与分组（通用/一级/二级），供个人主页摘要、权限总览与超管权限开关使用；含预留给超管的数据导出/账号创建管理权限。
 * 边界：不修改 role/user 权限位，不发起请求；真正的访问控制由后端按权限位校验。
 * 关联：apps/api/prisma/schema.prisma（role）、stores/auth.ts、views/AppProfileView.vue、views/AppPermissionsView.vue、route roles.ts。
 */
import type { AuthUser } from './stores/auth'

export type PermissionKey = keyof AuthUser['permissions']
export type PermissionGroup = 'general' | 'level1' | 'level2'

export interface PermissionInfo {
  key: PermissionKey
  group: PermissionGroup
  title: string
  description: string
}

export interface PermissionGroupInfo {
  key: PermissionGroup
  title: string
  hint: string
}

/** 一级权限（可分别开关给普通管理员/标注员）与二级权限（写死仅超管）；通用权限暂未启用，保留分组。 */
export const PROFILE_PERMISSIONS: readonly PermissionInfo[] = [
  {
    key: 'canLabel',
    group: 'level1',
    title: '标注数据',
    description: '进入标注工作台，查看待标数据并提交自己的标注结果。',
  },
  {
    key: 'visionData',
    group: 'level1',
    title: '可视化前端元数据',
    description: '控制标注页“当前片段”元数据的隐藏与展开；普通管理员与标注员默认开启，超管可关闭。关闭后对应角色默认看不到元数据，点击按钮会提示暂无权限。',
  },
  {
    key: 'canHandleConfuse',
    group: 'level1',
    title: '处理抄送标注',
    description: '查看并处理五票无多数被抄送的冲突案件，提交普通管理员终判；普通管理员默认开启，普通标注员默认关闭，超级管理员始终可用且不可被修改。',
  },
  {
    key: 'canViewOthersResults',
    group: 'level1',
    title: '查看他人结果',
    description: '查看其他标注员在每个窗口留下的标签和账号显示名；普通管理员默认开启，普通标注员默认关闭，超级管理员始终可用且不可被修改。',
  },
  {
    key: 'canViewProgress',
    group: 'level2',
    title: '查看标注进度',
    description: '查看标注员的进度统计；二级权限，固定仅超级管理员可用。',
  },
  {
    key: 'canImportSplit',
    group: 'level2',
    title: '数据导入与切分',
    description: '上传 CSV + 视频文件夹生成切分计划，确认后输出 txt、实体切片并写入 data_pose / data_video；二级权限，固定仅超级管理员可用。',
  },
  {
    key: 'canExportData',
    group: 'level2',
    title: '数据导出',
    description: '预留权限：后续通用标注/终判数据导出（以最终 label 字段为基）；当前仅音频工作台由超管导出已定稿的 audio_result，通用导出尚未接入此权限位。',
  },
  {
    key: 'canManageUsers',
    group: 'level2',
    title: '账号创建管理',
    description: '查看与创建账号、停用/启用账号、重置密码与修改显示名（/app/accounts）；仅超级管理员可用，不提供硬删除或角色修改。',
  },
]

/** 二级权限中仅展示、没有 role 列的仓库入口项。 */
export interface DisplayOnlyPermissionCard {
  key: 'dataAssets'
  group: 'level2'
  title: string
  description: string
}

export const LEVEL2_EXTRA_CARDS: readonly DisplayOnlyPermissionCard[] = [
  {
    key: 'dataAssets',
    group: 'level2',
    title: '数据资产',
    description: '查看姿态与音频数据资产统计（仓库），仅超级管理员可使用。',
  },
]

export const PERMISSION_GROUPS: readonly PermissionGroupInfo[] = [
  {
    key: 'general',
    title: '通用权限',
    hint: '预留分组，本轮暂未启用。',
  },
  {
    key: 'level1',
    title: '一级权限',
    hint: '可由超管用左右开关分别控制普通管理员与标注员；超管始终开启。',
  },
  {
    key: 'level2',
    title: '二级权限',
    hint: '固定仅超级管理员可用，仅作展示，不提供开关。',
  },
]
