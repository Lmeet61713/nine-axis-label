/**
 * 模块：Prisma CLI 配置（T03 数据库连接 / 五表最小核心）
 * 职责：指定 schema/migrations 路径，并从 .env 读取 DATABASE_URL。
 * 边界：只承载 CLI 配置；五表模型在 prisma/schema.prisma、迁移在 prisma/migrations。
 * 关联：ADR-0002、ADR-0008；docs/数据模型对齐.md；tasks T03。
 */
import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env["DATABASE_URL"],
  },
});
