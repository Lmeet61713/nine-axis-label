/**
 * 模块：API 测试配置（T02）
 * 职责：限定 Vitest 使用 node 环境、只匹配 test 目录下的 *.test.ts。
 * 边界：不包含业务测试逻辑。
 * 关联：tasks T02。
 */
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // 权限测试会临时切换 role 表权限位并在结束后恢复，关闭跨文件并行避免与标注/姿态测试互相干扰。
    fileParallelism: false,
  },
})
