# RegistryFlow

用一个 Cloudflare Worker 拉取多个公开容器仓库的镜像。无需自备域名、KV 或 R2。默认使用 Fixed 原生流，支持 Docker 客户端的 Range 续传。

## 一键部署

[![部署到 Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/En1s0o/registry-flow)

点击按钮，登录 Cloudflare 并连接 Git 账号，指定新仓库和 Worker 名称。**保留以下三个默认值即可匿名拉取 Docker Hub 公开镜像。**

| 表单字段 | 默认值 | 何时修改 |
| --- | --- | --- |
| `DOMAIN` | `workers.dev` | 需要五个仓库入口时，填写 Cloudflare 托管的域名，如 `example.com`，不带协议、端口或路径 |
| `DOCKERHUB_USERNAME` | `-` | 使用 Docker Hub 账号拉取时，填写用户名（明文） |
| `DOCKERHUB_TOKEN` | `-` | Docker Hub 只读访问令牌（明文），建议保留 `-` |

**三个输入框都是明文，Cloudflare 会把填写的值写入新仓库的 Git 历史。** 建议保留两个 `-`，部署后再通过 [Cloudflare Secret](#账号与访问范围) 配置认证。请勿在表单中填写密码。

表单要求非空。保留部署命令 `npm run deploy`，点击 **Deploy**。

### 默认地址

在 Worker 的「设置 → 域和路由」找到分配的地址，替换下方示例域名。

```bash
docker pull registry-flow.example.workers.dev/hello-world:latest
```

默认入口只代理 Docker Hub，单段镜像名自动补全 `library/`。

### 自定义域名

填写 `example.com` 后，部署脚本会绑定下列五个子域名，关闭默认 `workers.dev` 入口。根域名本身不会被绑定。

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

## 账号与访问范围

表单保留两个 `-` 时，新部署默认匿名拉取。要启用认证，打开 Worker 的「设置 → 变量和机密」，同时添加以下两项并保存部署。

- `DOCKERHUB_USERNAME` 选「文本」，填写 Docker Hub 用户名。
- `DOCKERHUB_TOKEN` 选「机密」，填写 Docker Hub 只读访问令牌（PAT）。

`npm run deploy` 会跳过 `-`，保留控制台已有的配置。如果在表单中填写了 Token，脚本会将它作为 Secret 上传，但无法清除 Git 历史中的明文。要恢复匿名拉取，确保仓库中两项都为 `-`，并删除控制台中的两项配置。只配置一项会导致 Docker Hub 拉取失败。其他仓库始终匿名拉取。

**启用认证后，所有能访问 Docker Hub 入口的人都会共享账号配额。** 仅供自用时，建议设置 `ALLOW_IPS`。只支持公开仓库的 GET 和 HEAD 请求，不支持推送或私有镜像。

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

### 单独维护本地路由

需要自行选择域名和仓库时，将 `wrangler.toml` 复制为 `wrangler.local.toml`。在副本中移除 `DOMAIN`、`DOCKERHUB_USERNAME` 和 `DOCKERHUB_TOKEN`，在 `[vars]` 之前加入域名绑定，并在末尾添加对应的上游映射。

```toml
# 在 [vars] 之前
workers_dev = false
routes = [{ pattern = "docker.example.com", custom_domain = true }]

# 在原有 [vars] 配置之后
[vars.REGISTRIES]
"docker.example.com" = "registry-1.docker.io"
```

`npm run deploy` 优先使用该本地文件，跳过自动绑定。`REGISTRIES` 为显式映射，仅允许列出的入口。Git 会忽略本地配置，Cloudflare 远程构建无法读取它。

## 许可证

[MIT](LICENSE)
