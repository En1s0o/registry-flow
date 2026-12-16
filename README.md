# RegistryFlow

用一个 Cloudflare Worker 拉取公开容器镜像，无需 KV 或 R2。支持 Docker 客户端通过 Range 续传，不支持推送或私有镜像。

## 一键部署

点击按钮创建新仓库和 Worker。`DOMAIN` 推荐填写[自定义域名](#自定义域名推荐)，也可保留 `workers.dev`。部署命令保持 `npm run deploy`。

[![部署到 Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/En1s0o/registry-flow)

## 从已有 GitHub 仓库部署

选择 **Continue with GitHub**，将 **Deploy command** 中的 `npx wrangler deploy` 替换为以下命令之一。

**自定义域名（推荐）**　将 `example.com` 换成你的域名，自动绑定五个入口。

```bash
DOMAIN=example.com npm run deploy
```

**默认地址**　未自定义 `DOMAIN` 时使用 `workers.dev`，仅代理 Docker Hub。

```bash
npm run deploy
```

在 Worker 的「设置 → 域和路由」查看实际地址，替换 `docker pull registry-flow.example.workers.dev/hello-world:latest` 中的域名。

## 配置 Docker Hub 认证（推荐）

匿名拉取时，共享 IP 的[配额](https://docs.docker.com/docker-hub/usage/pulls/)耗尽会导致 HTTP 429。**建议部署后配置 Docker Hub 用户名和只读 Token**，使用账号配额。

1. 在 Docker Hub [创建个人访问令牌](https://docs.docker.com/security/access-tokens/personal-access-tokens/)，权限选择 **Repo Public Read-only**。
2. 打开 Cloudflare 控制台的 **Workers & Pages → 你的 Worker → 设置 → 变量和机密**，同时添加以下两项并点击 **部署**。
   - `DOCKERHUB_USERNAME` 选「文本」，填写 Docker Hub 用户名。
   - `DOCKERHUB_TOKEN` 选「机密」，填写只读 Token。请勿使用账号密码或将 Token 写入 Git。

所有访问者共享该账号的拉取配额，仅供自用时建议设置 `ALLOW_IPS`。删除两项即可恢复匿名拉取，其他仓库始终匿名拉取。

## 自定义域名（推荐）

在 `DOMAIN` 填写 Cloudflare 托管的域名，如 `example.com`，不带协议、端口或路径。部署前确认以下子域名未被占用，且部署身份有 Workers Routes 编辑权限。

| 入口 | 上游 |
| --- | --- |
| docker.example.com | registry-1.docker.io |
| ghcr.example.com | ghcr.io |
| gcr.example.com | gcr.io |
| quay.example.com | quay.io |
| k8s.example.com | registry.k8s.io |

部署后 `workers.dev` 入口关闭，根域名不受影响。等待证书生效后即可拉取。

```bash
docker pull docker.example.com/hello-world:latest
docker pull ghcr.example.com/home-assistant/home-assistant:stable
```

<details>
<summary>高级配置</summary>

在 Worker 的「设置 → 变量和机密」中按需添加。

- `BUFFER_MODE` 默认 `fixed`，校验完整镜像层长度。设为 `native` 直接转发。
- `ALLOW_IPS` 填写允许访问的客户端 IP，以逗号分隔。
- `EXTRA_UPSTREAM_HOSTS` 指定额外信任的仓库、认证服务或 CDN 主机名，以逗号分隔。

长度未知、HTTP 压缩或 Range 请求会直接转发。断流后由 Docker 决定是否续传。

</details>

<details>
<summary>本地测试与部署</summary>

使用 Node.js 22.22 或更新版本。先执行 `npm ci` 和 `npm test`，再用 `npm run deploy -- --dry-run` 预演。确认后运行 `npx wrangler login` 和 `npm run deploy`。

环境变量 `DOMAIN` 优先于 [wrangler.toml](wrangler.toml) 中的值。仅修改 Worker 运行时变量不会创建域名绑定。

手动配置路由时，将 `wrangler.toml` 复制为 `wrangler.local.toml`，用以下内容替换整个 `[vars]` 段。该文件由 Git 忽略，本地部署优先使用它并跳过自动绑定。

```toml
workers_dev = false
routes = [{ pattern = "docker.example.com", custom_domain = true }]

[vars.REGISTRIES]
"docker.example.com" = "registry-1.docker.io"
```

升级时请从 `[vars]` 移除 Docker Hub 凭据。若 Token 曾提交至 Git，请撤销并更换。

</details>

[MIT](LICENSE)
