# RegistryFlow

用一个 Cloudflare Worker 拉取多个公开容器仓库的镜像。无需自备域名、KV 或 R2。默认使用 Fixed 原生流，支持 Docker 客户端的 Range 续传。

## 一键部署

| 方式 | 部署前准备 | 部署 |
| --- | --- | --- |
| 匿名拉取 | 无需 Docker Hub 账号 | [![匿名部署到 Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/En1s0o/registry-flow) |
| Docker Hub 认证 | 用户名和只读访问令牌 | [![使用 Docker Hub 账号部署到 Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/En1s0o/registry-flow/tree/dockerhub) |

1. 点击对应按钮，登录 Cloudflare，连接 Git 账号，指定新仓库和 Worker 名称。
2. `DOMAIN` 保留 `workers.dev`，或改为你在 Cloudflare 托管的域名，例如 `example.com`。不填协议、端口或路径。表单要求非空。`BUFFER_MODE` 保留 `fixed` 即可。
3. 认证版还需填写 `DOCKERHUB_USERNAME` 和 `DOCKERHUB_TOKEN` 两项 Secret。保留部署命令 `npm run deploy`，点击 Deploy。

Cloudflare 会创建与 Worker 关联的 Git 仓库。域名属于普通配置，建议将新仓库设为私有。不要把令牌写入 Git、普通环境变量或构建命令。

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

匿名版遇到 Docker Hub 拉取配额耗尽（HTTP 429）时，可在「设置 → 变量和机密」添加上述两项 Secret，无需重建 Worker。认证版使用 Docker Hub 只读 PAT，其他仓库仍匿名拉取。

**所有能访问 Docker Hub 入口的人都会共享账号配额。** 仅供自用时，建议设置 `ALLOW_IPS`。只支持公开仓库的 GET 和 HEAD 请求，不支持推送或私有镜像。

## 配置

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `DOMAIN` | `workers.dev` | 部署时选择默认入口或自动绑定五个域名。修改后需要重新运行部署脚本 |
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

需要自行选择域名和仓库时，将 `wrangler.toml` 复制为 `wrangler.local.toml`。在副本中移除 `DOMAIN`，在 `[vars]` 之前加入域名绑定，并在末尾添加对应的上游映射。

```toml
# 在 [vars] 之前
workers_dev = false
routes = [{ pattern = "docker.example.com", custom_domain = true }]

# 在原有 [vars] 配置之后
[vars.REGISTRIES]
"docker.example.com" = "registry-1.docker.io"
```

`npm run deploy` 优先使用该本地文件，跳过自动绑定。`REGISTRIES` 为显式映射，仅允许列出的入口。Git 会忽略本地配置，Cloudflare 远程构建无法读取它。

### 维护部署按钮

匿名版使用 `main` 分支。认证版使用 `dockerhub` 分支，仅多一个声明两项 Secret 名称的 `.dev.vars.example` 文件。更新模板时，将 `main` 合并到 `dockerhub`，保持两版代码一致。

## 许可证

[MIT](LICENSE)
