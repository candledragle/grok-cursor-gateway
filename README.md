# grok-cursor-gateway

把本机已登录的 Grok Build / Cursor CLI（`grok`）暴露成一个本地 OpenAI Responses API，供 Pi、CC Switch、Codex 这类只认 HTTP 网关的客户端使用。

```text
Pi / CC Switch / Codex
        |
        |  OpenAI Responses API
        v
http://127.0.0.1:8788
        |
        |  补 CLI 请求头、映射推理档位、临期刷新登录态
        v
https://cli-chat-proxy.grok.com/v1/responses
```

## 为什么需要这层

`grok` CLI 的上游已经是 Responses API，但客户端不能把地址直接填进 Pi：

- 直连会校验 `x-grok-client-version` 等 CLI 请求头。
- `~/.grok/auth.json` 里的访问凭证大约一小时过期。
- 请求没有 `tools` 时如果还带 `tool_choice`，上游会返回 400。

这个网关只做协议适配，不启动 Grok 的内置 Agent，因此 Pi 自己的 `bash`、读文件等工具调用可以原样透传。

## 前置条件

- Node.js 20 或更高版本
- 已安装并登录 `grok` CLI：`grok login`，然后 `grok models` 能列出模型
- 默认读取 `~/.grok/auth.json`，刷新时调用 `~/.grok/bin/grok`

## 启动

```bash
node server.mjs
```

Windows 后台启动：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-gateway.ps1
```

可选环境变量：

| 变量 | 默认 |
| --- | --- |
| `GROK_GATEWAY_HOST` | `127.0.0.1` |
| `GROK_GATEWAY_PORT` | `8788` |
| `GROK_AUTH_PATH` | `~/.grok/auth.json` |
| `GROK_EXE_PATH` | `~/.grok/bin/grok`（Windows 为 `grok.exe`） |
| `GROK_CLIENT_VERSION` | `1.0.100` |
| `GROK_UPSTREAM_BASE` | `https://cli-chat-proxy.grok.com/v1` |

健康检查：`GET http://127.0.0.1:8788/health`

## 模型名

对外提供这些别名，实际都请求上游 `grok-4.7`，区别只是 `reasoning.effort`：

- `grok-4.7`
- `grok-4.7-low`
- `grok-4.7-medium`
- `grok-4.7-high`
- `grok-4.7-xhigh`

Cursor 桌面版里的 Auto 不是这个上游上的独立模型，本仓库不提供对应别名。

## 接到 Pi

在 Pi 的 `models.json` 里增加一个 provider，例如：

```json
{
  "providers": {
    "grok": {
      "name": "Grok",
      "baseUrl": "http://127.0.0.1:8788/v1",
      "api": "openai-responses",
      "apiKey": "local",
      "models": [
        {
          "id": "grok-4.7-high",
          "name": "Grok 4.7 High",
          "reasoning": true,
          "input": ["text", "image"],
          "contextWindow": 256000,
          "maxTokens": 65536
        }
      ]
    }
  }
}
```

`apiKey` 只是占位。真实凭证留在本机 `~/.grok/auth.json`，不要写进 Pi 配置，也不要提交到 Git。

## 接到 CC Switch / Codex

新增一个 OpenAI Responses provider：

- Base URL：`http://127.0.0.1:8788/v1`
- Wire API：`responses`
- API Key：任意非空占位符

CC Switch 的 Codex 聚合模式可以把这个本地地址和其他 provider 放在一起切换。

## 许可

MIT。仓库不包含登录凭证、个人路径或本机数据库。
