/**
 * 模块：@nine-axis-label/shared 入口（T02）
 * 职责：统一导出冻结常量与角色枚举。
 * 边界：只导出常量/类型/纯函数，不放数据库访问或业务副作用。
 * 关联：ADR-0001、ADR-0006；tasks T02。
 */
export * from './constants.js'
export * from './roles.js'
