/**
 * 模块：角色枚举（T02 / PRD v2.7 §2.1）
 * 职责：定义 annotator / admin / super_admin 三种在线人员角色与 Role 类型。
 * 边界：不含权限矩阵判断逻辑；管理员权限位（can_review/can_vote/can_view_cc）在 API 层按超管配置校验。
 * 关联：PRD v2.7 §2.1/§2.2、ADR-0007；tasks T03/T04。
 */
export const ROLES = ['annotator', 'admin', 'super_admin'] as const

export type Role = (typeof ROLES)[number]
