# nginx（生产反向代理草案）

> 状态：**未启用**，仅提前占位。当前本地开发用 Vite dev server（`:5173`）代理 `/api` 到 Fastify（`:3000`），不经过 Nginx。

## 文件

- `default.conf`：单机生产拓扑草案（静态前端 + `/api` 反代 + `/media` Range 直出）。

## 何时启用

- T08（媒体直出）/ 单机部署阶段，或用户决定上 Docker/Nginx 时。
- 启用时要同步：`apps/web` 构建产物路径、`apps/api` 容器地址、媒体只读挂载路径、短时签名 URL 校验（ADR-0003）、HTTPS 证书。

## 当前不做

- 不安装 Nginx、不写 SSL 证书、不起容器。
- 不把视频字节交给 Fastify 代理；`/media/` 由 Nginx 直接读只读挂载目录。
