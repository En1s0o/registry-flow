# RegistryFlow

用一个 Cloudflare Worker 拉取多个公开容器仓库的镜像。无需自备域名、KV 或 R2。默认使用 Fixed 原生流，支持 Docker 客户端的 Range 续传。

## 一键部署

[![部署到 Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/En1s0o/registry-flow)

1. 点击按钮，登录 Cloudflare，连接 Git 账号并指定新仓库和 Worker 名称。
2. **推荐在 `DOMAIN` 中填写[自定义域名](#自定义域名推荐)**（如 `example.com`），自动绑定五个仓库入口。只需 Docker Hub 时，保留默认值 `workers.dev` 即可。
3. 保留部署命令 `npm run deploy`，点击 **Deploy**。

## 配置 Docker Hub 认证（推荐）

**建议部署后在 Cloudflare 控制台配置 Docker Hub 用户名和只读 Token。** 默认可匿名拉取，但共享出口 IP 的匿名配额可能耗尽，导致 HTTP 429。认证后使用账号的[拉取配额](https://docs.docker.com/docker-hub/usage/pulls/)。

1. 在 Docker Hub [创建个人访问令牌（PAT）](https://docs.docker.com/security/access-tokens/personal-access-tokens/)，权限选择 **Repo Public Read-only**。
2. 在 Cloudflare 控制台打开 **Workers & Pages → 你的 Worker → 设置 → 变量和机密**，添加下表两项。
3. 确认两项都已填写，点击 **部署** 保存。后续运行 `npm run deploy` 会保留这两项设置。

| 变量名 | 类型 | 填写内容 |
| --- | --- | --- |
| `DOCKERHUB_USERNAME` | 文本（Text） | Docker Hub 用户名 |
| `DOCKERHUB_TOKEN` | 机密（Secret） | 刚创建的只读 Token |

请勿使用账号密码或把 Token 写入 Git。只配置一项会导致 Docker Hub 拉取失败。删除两项即可恢复匿名拉取，其他仓库始终匿名拉取。

**启用认证后，所有能访问 Docker Hub 入口的人都会共享账号配额。** 仅供自用时，建议先设置 [`ALLOW_IPS`](#高级配置)。只支持公开仓库的 GET 和 HEAD 请求，不支持推送或私有镜像。

## 拉取镜像

### 默认地址

在 Worker 的「设置 → 域和路由」找到分配的地址，替换下方示例域名。

```bash
docker pull registry-flow.example.workers.dev/hello-world:latest
```

默认入口只代理 Docker Hub，单段镜像名自动补全 `library/`。

### 自定义域名（推荐）

填写由 Cloudflare 托管的域名，不带协议、端口或路径。以 `example.com` 为例，部署脚本会绑定下列五个子域名，关闭默认 `workers.dev` 入口。根域名本身不会被绑定。

| 入口 | 上游 |
| --- | --- |
| docker.example.com | registry-1.docker.io |
| ghcr.example.com | ghcr.io |
| gcr.example.com | gcr.io |
| quay.example.com | quay.io |
| k8s.example.com | registry.k8s.io |

**部署前请确认这五个域名没有被其他服务占用。** 部署身份需有对应区域的 Workers Routes 编辑权限。首次绑定后，请等待 Cloudflare 签发证书再拉取镜像。

```bash
docker pull docker.example.com/hello-world:latest
docker pull ghcr.example.com/home-assistant/home-assistant:stable
```

## 高级配置

以下变量无需在部署表单中填写。可按需在 Worker 设置中添加。

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `BUFFER_MODE` | `fixed` | 校验完整镜像层的传输长度。设为 `native` 直接转发 |
| `ALLOW_IPS` | 未设置 | 允许访问的客户端 IP，以逗号分隔 |
| `EXTRA_UPSTREAM_HOSTS` | 未设置 | 额外信任的仓库、认证服务或 CDN 主机名，以逗号分隔 |

Fixed 在长度未知、内容经过 HTTP 压缩或客户端请求 Range 时直接转发。两种模式都不主动中断低速连接，断流后由 Docker 决定是否续传。

## 本地测试与部署

使用 Node.js 22.22 或更新版本。Wrangler 仅用于开发和部署，Worker 无第三方运行时依赖。

```bash
npm ci
npm test
npm run deploy -- --dry-run
npx wrangler login
npm run deploy
```

部署脚本读取 [wrangler.toml](wrangler.toml) 中的 `DOMAIN`，也可以使用构建环境变量覆盖，例如 `DOMAIN=example.com npm run deploy`。仅在控制台修改运行时变量不会创建域名绑定。

从旧版升级时，请从 `wrangler.toml` 的 `[vars]` 中删除两项 Docker Hub 配置，包括值为 `-` 的占位项。如果真实 Token 曾提交到 Git，请撤销它并在控制台配置新 Token。

### 单独维护本地路由

需要自行选择域名和仓库时，将 `wrangler.toml` 复制为 `wrangler.local.toml`。在副本中用以下配置替换整个 `[vars]` 段。

```toml
workers_dev = false
routes = [{ pattern = "docker.example.com", custom_domain = true }]

[vars.REGISTRIES]
"docker.example.com" = "registry-1.docker.io"
```

`npm run deploy` 优先使用该本地文件，跳过自动绑定。`REGISTRIES` 为显式映射，仅允许列出的入口。Git 会忽略本地配置，Cloudflare 远程构建无法读取它。

## 许可证

[MIT](LICENSE)
