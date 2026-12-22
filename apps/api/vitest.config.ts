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
  },
})
