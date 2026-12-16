# RegistryFlow

用一个 Cloudflare Worker 代理多个公开容器镜像仓库。默认支持 Docker Hub，无需自备域名、安装依赖或配置存储。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/En1s0o/registry-flow)

## 功能

- 只接受 GET 和 HEAD，支持镜像拉取、标签列表和 OCI referrers。支持公开仓库，不支持推送或私有镜像。
- 使用原生流传输镜像层，转发 Docker 的 Range 续传请求。
- 可选 Docker Hub 只读账号、客户端 IP 白名单和多个自定义域名。

## 快速部署

1. 点击上方 **Deploy to Cloudflare**，登录 Cloudflare 并连接 Git 账号。
2. 确认仓库名和 Worker 名，保留默认配置并部署。
3. 在 Worker 的「设置 → 域和路由」找到分配的 `workers.dev` 地址。

也可在项目根目录执行 `npx wrangler@4 login` 和 `npx wrangler@4 deploy` 手动部署。

## 拉取镜像

将示例地址换成你的 Worker 域名，镜像名前无需添加 `https://`。

```bash
docker pull registry-flow.example.workers.dev/hello-world:latest
docker pull registry-flow.example.workers.dev/tensorflow/tensorflow:2.12.0
```

单段镜像名会自动补全 Docker Hub 的 `library/` 前缀。访问 `/v2/` 只能验证入口，拉取 `hello-world` 可以同时验证上游和镜像传输。

## 自定义域名（可选）

准备好由 Cloudflare 管理的域名。首次配置时，将 [wrangler.toml](wrangler.toml) 复制为 `wrangler.local.toml`。在副本中用下面的内容替换 `workers_dev = true` 这一行。

```toml
workers_dev = false
routes = [
  { pattern = "docker.example.com", custom_domain = true },
  { pattern = "ghcr.example.com", custom_domain = true },
]
```

在文件末尾添加对应的上游映射。将两处示例域名换成自己的域名。

```toml
[vars.REGISTRIES]
"docker.example.com" = "registry-1.docker.io"
"ghcr.example.com" = "ghcr.io"
```

`routes` 负责域名绑定，`REGISTRIES` 决定每个入口访问哪个仓库。设置映射后只接受表中列出的入口。还可使用 `gcr.io`、`quay.io` 和 `registry.k8s.io`。

```bash
npx wrangler@4 deploy --config wrangler.local.toml
docker pull ghcr.example.com/home-assistant/home-assistant:stable
```

本地配置已被 Git 忽略。使用自定义域名时，每次手动部署都要指定该文件。Git 自动构建读取仓库中的公开配置，不会读取本地文件。

## Docker Hub 账号（可选）

默认匿名拉取。若要使用自己的 Docker Hub 配额，在 Cloudflare 的 Worker「设置 → 变量和机密」中同时添加 `DOCKERHUB_USERNAME` 和 `DOCKERHUB_TOKEN`。令牌使用只读权限，类型选择 **Secret**，不要写进仓库。

**所有可访问入口的用户都会共享账号配额。** 仅供自用时，建议先设置 `ALLOW_IPS`。Worker 会先确认仓库可公开读取，再向 Docker Hub 申请拉取令牌。其他仓库仍匿名访问。

## 环境变量

空值选项默认省略。需要时在 Worker 设置中添加，或在 Wrangler 配置的 `[vars]` 中启用对应示例并替换示例值。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `BUFFER_MODE` | `fixed` | 校验完整镜像层的传输长度。设为 `native` 可直接转发上游响应体 |
| `REGISTRIES` | 未设置 | 自定义入口域名到仓库主机名的映射，见上方示例 |
| `ALLOW_IPS` | 空 | 允许访问的客户端 IP，以逗号分隔。留空允许所有客户端 |
| `EXTRA_UPSTREAM_HOSTS` | 空 | 额外信任的仓库、认证服务或 CDN 主机名，以逗号分隔 |

Fixed 在长度未知、内容经过 HTTP 压缩或客户端请求 Range 时直接转发。两种模式都不会主动中断低速连接。传输中断后由 Docker 决定是否续传。

## 本地开发与测试

使用 Node.js 22.22 或更新版本。在项目根目录执行以下命令。

```bash
node --test worker.test.mjs
npx workerd test test/streams.capnp
npx wrangler@4 dev --local
```

前两项分别验证代理逻辑和 Workers 运行时的长度校验。开发服务启动后，在另一个终端执行 `curl -i http://127.0.0.1:8787/v2/`。

## 许可证

[MIT](LICENSE)
