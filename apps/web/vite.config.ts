/**
 * 模块：Vite 开发/构建配置（T02）
 * 职责：启用 Vue 插件，绑定 127.0.0.1:5173，并将 `/api` 代理到 `http://127.0.0.1:3000`。
 * 边界：不含生产 Nginx 配置（见 deploy/nginx）。
 * 关联：tasks T02；deploy/README.md。
 */
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
    },
  },
})
