# MCP (Model Context Protocol) 原理学习笔记

> 以 delivery-service 和 math-service 两个项目为例讲解。2026-05-31

---

## 一、架构全景

```
┌─────────────────────────────────────────────────┐
│                  Claude Code (AI)               │
│                                                 │
│  用户提问: "查一下zhangsan的快递"                 │
│       │                                         │
│       ▼                                         │
│  Claude Code 决定调用工具:                        │
│  delivery_query_packages({userId:"zhangsan"})    │
│       │                                         │
│       │  JSON-RPC over stdio (管道通信)          │
│       ▼                                         │
│  .mcp.json 告诉 Claude Code:                     │
│  "启动 node mcp-bridge.js"                       │
└─────────────────────────────────────────────────┘
         │                    │
         │  stdin (发送请求)    │  stdout (接收响应)
         ▼                    ▼
┌─────────────────────────────────────────────────┐
│              mcp-bridge.js (翻译层)              │
│                                                 │
│  JSON-RPC 请求  →  HTTP REST 调用  →  JSON-RPC  │
│                                                 │
│  例: tools/call("delivery_query_packages")       │
│       → GET http://localhost:3457/api/packages   │
│       → 把结果包回 MCP 格式返回给 AI             │
└─────────────────────────────────────────────────┘
         │                    │
         │  HTTP (localhost)   │
         ▼                    ▼
┌─────────────────────────────────────────────────┐
│              server.js (业务层)                  │
│                                                 │
│  Express REST API:                              │
│  GET  /api/packages        查所有快递            │
│  GET  /api/package/:id     查单个快递            │
│  GET  /api/package/:id/refund-check  退款检查    │
│  POST /api/complaint       创建投诉              │
│                                                 │
│  Mock 数据 (内存)                                │
└─────────────────────────────────────────────────┘
```

---

## 二、.mcp.json —— 配置文件

告诉 Claude Code **"有哪些外部服务可用，如何启动它们"**。

```json
{
  "mcpServers": {
    "delivery-service": {
      "command": "node",                          // 用什么启动
      "args": ["...delivery-service/mcp-bridge.js"], // 启动脚本路径
      "env": {
        "DELIVERY_API_URL": "http://localhost:3457"  // 环境变量，告诉 bridge 后端在哪
      }
    }
  }
}
```

Claude Code 读到这个文件后：
1. 用 `command` + `args` 以**子进程**方式启动 `mcp-bridge.js`
2. 通过 **stdin/stdout 管道** 与子进程通信
3. 把子进程暴露的 **tools** 注册为可调用的 "工具"

没有 `.mcp.json`，Claude Code 根本不知道有 delivery/math 服务存在。

---

## 三、mcp-bridge.js —— 协议翻译层

后端 API 是普通的 **HTTP REST** 接口（`GET /api/packages`），但 MCP 协议要求 **JSON-RPC over stdio**。bridge 负责转换：

```
              stdin (接收)                    stdout (发送)
              ──────────                      ──────────
Claude Code → {"method":"tools/list"}         → 工具列表 (JSON-RPC)
Claude Code → {"method":"tools/call",         → 执行结果 (JSON-RPC)
               "name":"delivery_query_packages",
               "arguments":{"userId":"zhangsan"}}

bridge 内部:
  tools/call → HTTP GET http://localhost:3457/api/packages?userId=zhangsan
  HTTP 响应  → 包成 MCP content 格式返回
```

核心代码逻辑：

```javascript
// 1. 从 stdin 读 JSON-RPC（每行一个完整 JSON）
process.stdin.on("data", (chunk) => {
  // 按行解析 → handleMessage(msg)
});

// 2. 启动握手：告诉客户端我有啥能力
case "initialize":
  send({ result: { protocolVersion: "2024-11-05", capabilities: { tools: {} } } });

// 3. 返回工具清单：AI 就知道能调哪些函数了
case "tools/list":
  send({ result: { tools: [
    { name: "delivery_query_packages", inputSchema: { ... } },
    { name: "handle_delivery_issue", inputSchema: { ... } },
  ]}});

// 4. 执行工具：翻译成 HTTP 请求，调后端 API
case "tools/call":
  result = await apiCall("GET", `/api/packages?userId=${args.userId}`);
  send({ result: { content: [{ type: "text", text: JSON.stringify(result) }] } });
```

### 为什么分出 bridge，不直接调 API？

| | 直接调 HTTP API | 通过 MCP Bridge |
|---|---|---|
| AI 调用方式 | ❌ 需要手动写 curl/代码 | ✅ AI 自动选择工具+参数 |
| 工具发现 | ❌ AI 不知道有哪些接口 | ✅ `tools/list` 自动暴露 |
| 参数校验 | ❌ 手动拼接 | ✅ `inputSchema` 约束格式 |
| 复杂多步推理 | ❌ 每次都要人指挥 | ✅ 复合工具内部 Agent Loop 自动完成 |

**bridge 把 REST API 包装成了 AI 能直接使用的"函数调用"**，这就是 MCP 的核心价值。

---

## 四、JSON-RPC 是什么

**JSON-RPC = JSON Remote Procedure Call**，就是用 JSON 格式远程调用函数。本质上和 HTTP REST 一样是"请求-响应"，但更轻量。

```
═══════════════════════════════════════════════════════════
                     HTTP REST (server.js)
═══════════════════════════════════════════════════════════
请求:  POST /api/add
      Content-Type: application/json
      {"a": 3, "b": 5}

响应:  HTTP/1.1 200 OK
      {"result": 8}
───────────────────────────────────────────────────────────
                      JSON-RPC (mcp-bridge)
═══════════════════════════════════════════════════════════
请求:  {"jsonrpc":"2.0", "method":"tools/call",
        "params":{"name":"add","arguments":{"a":3,"b":5}},
        "id": 7}

响应:  {"jsonrpc":"2.0", "id":7,
        "result":{"content":[{"type":"text","text":"8"}]}}
```

区别：
- HTTP REST 走 TCP 端口，需要服务器一直监听
- JSON-RPC 走 **stdin/stdout 管道**，Claude Code 启动子进程后通过管道收发消息，不需要额外端口

为什么 MCP 用 JSON-RPC 而不是 HTTP？因为**子进程管道通信不需要网络端口、不占 IP、进程死了连接自动断**，比 HTTP 更适合"临时启动一个助手进程"的场景。

---

## 五、MCP 协议怎么通过大模型调用的（四层调用链）

MCP **不是**大模型直接调 HTTP，而是分了四层：

```
┌─────────────────────────────────────────────────────┐
│ 第1层: Function Calling（模型能力）                    │
│                                                      │
│ Claude Code 把 tools/list 返回的内容，转换成           │
│ Anthropic API 的 tools 参数发给模型                    │
│                                                      │
│ 发给模型:                                             │
│   messages: [{"role":"user", "content":"3+5等于几?"}] │
│   tools: [{                                           │
│     name: "add",                                     │
│     description: "加法运算",                          │
│     input_schema: {properties:{a:{type:"number"},...}}│
│   }]                                                 │
│                                                      │
│ 模型返回:                                             │
│   {"type":"tool_use", "name":"add",                  │
│    "input":{"a":3,"b":5}}                            │
│                                                      │
│ 模型不执行函数，它只是说"我想调 add(a=3,b=5)"          │
└─────────────────────────────────────────────────────┘
         │
         │ Claude Code 拿到模型返回的 tool_use
         ▼
┌─────────────────────────────────────────────────────┐
│ 第2层: Claude Code 路由到 MCP bridge                  │
│                                                      │
│ Claude Code 发现 tool name="add" 来自 math-service    │
│ → 在进程池里找到 math-service 的 bridge 子进程         │
│ → 往它的 stdin 写入:                                  │
│                                                      │
│ {"jsonrpc":"2.0","method":"tools/call",              │
│  "params":{"name":"add","arguments":{"a":3,"b":5}},   │
│  "id":7}                                             │
└─────────────────────────────────────────────────────┘
         │
         │ 桥接进程读到 stdin
         ▼
┌─────────────────────────────────────────────────────┐
│ 第3层: mcp-bridge 翻译成 HTTP（实际执行）             │
│                                                      │
│ case "tools/call":                                   │
│   result = await apiCall("POST", "/api/add", args)   │
│          ↓                                           │
│   POST http://localhost:3456/api/add                 │
│   Body: {"a":3, "b":5}                               │
│          ↓                                           │
│   响应: {"result":8}                                  │
│          ↓ 包回 JSON-RPC 格式                         │
│   send({id:7, result:{content:[...]}})               │
│          ↓ 写到 stdout                               │
└─────────────────────────────────────────────────────┘
         │
         │ Claude Code 从 bridge 的 stdout 读到结果
         ▼
┌─────────────────────────────────────────────────────┐
│ 第4层: Claude Code 把结果还给模型                      │
│                                                      │
│ 在下一轮模型请求里追加:                                │
│   messages.push({                                    │
│     role: "user",                                    │
│     content: [{"type":"tool_result",                 │
│                "tool_use_id":"...",                  │
│                "content":"{\"result\":8}"}]           │
│   }])                                                │
│                                                      │
│ 模型看到结果后回复用户: "3+5等于8"                     │
└─────────────────────────────────────────────────────┘
```

---

## 六、inputSchema 的作用

```javascript
inputSchema: {
  type: "object",
  properties: {
    a: { type: "number", description: "第一个加数" },
    b: { type: "number", description: "第二个加数" },
  },
  required: ["a", "b"],
}
```

这段被 Claude Code 原样塞进发给 Anthropic API 的 `tools[].input_schema` 字段。模型读完 `inputSchema` 就知道：
- 这个工具叫 `add`
- 需要两个参数：`a`（数字）、`b`（数字）
- 两个都必须传

**inputSchema 就是工具的"函数签名"**，模型根据它自动决定要不要调、传什么参数。

---

## 七、两种 bridge 模式

| | math-service | delivery-service |
|---|---|---|
| 工具类型 | 简单工具（一个 API 调用 = 一个工具） | **简单+复合** 混合 |
| 示例 | `add`, `subtract`, `feedback` | `delivery_query_package`（简单）, `handle_delivery_issue`（复合） |
| 复合工具 | 无 | 内置 **Agent Loop**：多步推理查快递→退款检查→投诉，自动走完整流程 |

---

## 八、一句话总结

> **MCP = Claude Code 当中间人，把模型说"我想调这个函数"的意图，通过 stdin 管道发给 bridge 进程，bridge 翻译成 HTTP 请求调后端，结果原路返回给模型，模型再总结成自然语言回复用户。**

---

## 九、当前项目 MCP 排查备忘

| 检查项 | delivery-service | math-service |
|--------|:---:|:---:|
| 后端 API 运行 (3456/3457) | ✅ | ✅ |
| MCP bridge 文件存在 | ✅ | ✅ |
| `.mcp.json` 配置合法 | ✅ | ✅ |
| JSON-RPC stdio 握手 | ✅ | ✅ |
| 子进程 spawn 方式通信 | ✅ | ✅ |
| 完整初始化流程 | ✅ | ✅ |
| 工具调用 | ✅ | ✅ |

**注意：** bridge 代码和配置都没问题，MCP 连接失败时需确认 Claude Code 会话是全新启动的（不是在 bridge 创建前就开始的旧会话）。
