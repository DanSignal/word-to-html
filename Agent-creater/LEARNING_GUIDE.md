# Agent-Creater 学习指南：从浅到深理解 Agent 开发

> 读完这篇，大人就能自己开发一个 Agent：定义工具 → 构建图 → 拆解任务 → 调用 Skill → 接入 MCP → 输出结果。

---

## 目录

1. [一、鸟瞰：这个项目到底在做什么](#一鸟瞰这个项目到底在做什么)
2. [二、一次请求的完整旅程（调用链路）](#二一次请求的完整旅程调用链路)
3. [三、LangGraph 框架：Agent 的骨架](#三langgraph-框架agent-的骨架)
4. [四、子任务管理：从一句话到一个 DAG](#四子任务管理从一句话到一个-dag)
5. [五、工具系统：Agent 的手和脚](#五工具系统agent-的手和脚)
6. [六、MCP：让 Agent 调用外部世界](#六mcp让-agent-调用外部世界)
7. [七、Skill：注入领域知识](#七skill注入领域知识)
8. [八、微信消息网关：Agent 的实时耳朵](#八微信消息网关agent-的实时耳朵)
9. [九、实战：从头开发一个 Agent](#九实战从头开发一个-agent)

---

## 一、鸟瞰：这个项目到底在做什么

```
┌─────────────────────────────────────────────────────────────┐
│                      Agent-Creater                          │
│                                                             │
│  ┌──────────┐   ┌──────────────┐   ┌────────────────────┐  │
│  │ 微信消息   │──▶│  意图分析     │──▶│  拆解为子任务 DAG   │  │
│  │ H5 对话   │   │  (LLM 调用)   │   │  (LLM 调用)        │  │
│  │ CLI 输入  │   └──────────────┘   └───────┬────────────┘  │
│  └──────────┘                               │               │
│                                             ▼               │
│  ┌──────────────────────────────────────────────────────┐  │
│  │              分层并行执行 (DAG Executor)               │  │
│  │                                                      │  │
│  │  层级0: [任务1] ─────────────────────▶ 结果1         │  │
│  │  层级1: [任务2] [任务3] ──并行──▶ 结果2, 结果3       │  │
│  │  层级2: [任务4] ← 依赖 $2.orderId ──▶ 结果4          │  │
│  └──────────────────────┬───────────────────────────────┘  │
│                         ▼                                   │
│  ┌──────────┐   ┌──────────────┐   ┌────────────────────┐  │
│  │ 聚合结果  │◀──│  工具调用     │◀──│  外部服务 (MCP)    │  │
│  │ (LLM)    │   │  mock/http   │   │  delivery/math     │  │
│  └──────────┘   └──────────────┘   └────────────────────┘  │
│                                                             │
│  ┌──────────────────────────────────────────────────────┐  │
│  │  Skill 层 (领域知识注入)                              │  │
│  │  customer-service-responder / ticket-creator / ...   │  │
│  └──────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
```

**一句话总结**：用户说一句话 → LLM 分析意图 → 拆成多个有依赖关系的子任务 → 按 DAG 拓扑分层并行执行 → 每个子任务调用工具/mock/HTTP/MCP → 汇总结果 → LLM 加工成最终回复。

---

## 二、一次请求的完整旅程（调用链路）

以用户输入 `"帮我查一下张三的快递 P001，如果不满意就投诉"` 为例：

### Step 1: 入口 → 创建会话

```
浏览器 POST /chat/stream { message: "帮我查一下张三的快递 P001..." }
        │
        ▼
src/index.js  runServer()
        │
        ├── 创建 threadId（会话ID）
        ├── 初始化 state = { userInput: "帮我看下张三的快递...", messages: [] }
        └── 调用 graph.invoke(state, config)
```

### Step 2: LangGraph 执行图

```
graph.invoke()  ──▶  StateGraph 按拓扑顺序执行节点
                         │
        ┌────────────────┼────────────────┐
        ▼                ▼                ▼
   analyzeIntent   decomposeWithDeps   executeDAGNode   aggregateAndOutput
   (节点1)          (节点2)            (节点3)          (节点4)
```

### Step 3: 每个节点内部发生了什么

```
节点1: analyzeIntent (src/graph/nodes.js:124)
  ├── 加载 data/prompts.json 的 analyzeIntent 模板
  ├── 注入 {{capabilities}} 和 {{tools}} 变量
  ├── 调用 DeepSeek LLM:
  │     System: "你是一个需求分析助手。当前系统能力: 搜索/天气/快递..."
  │     User: "帮我查一下张三的快递 P001，如果不满意就投诉"
  │     LLM 返回 JSON: { needsClarify: false, analysis: "用户要查快递P001并可能投诉" }
  └── 更新 state: { analysis: "...", needsClarify: false }

节点2: decomposeWithDeps (src/graph/nodes.js:148)
  ├── 加载 data/prompts.json 的 decomposeWithDeps 模板
  ├── 注入 {{tools}}（可用工具列表 + 参数schema）和 {{analysis}}
  ├── 调用 DeepSeek LLM:
  │     System: "你是一个任务拆解助手。可用工具: web_search, weather_query..."
  │     Context: "用户要查快递P001并可能投诉"
  │     LLM 规划:
  │       [
  │         { id:"1", description:"查快递P001", toolName:"delivery_query_package",
  │           args:{packageId:"P001"}, deps:[] },
  │         { id:"2", description:"检查退款资格", toolName:"delivery_check_refund",
  │           args:{packageId:"P001"}, deps:["1"] },
  │         { id:"3", description:"投诉快递员", toolName:"create_complaint",
  │           args:{packageId:"P001", reason:"...", userId:"zhangsan"}, deps:["1","2"] }
  │       ]
  └── 更新 state: { subTasks: [...] }

节点3: executeDAGNode → executeDAG() (src/graph/nodes.js:77)
  ├── 层级0: 执行任务1 (无依赖，可以跑)
  │     resolveArgs("P001") → executeTool("delivery_query_package", {packageId:"P001"})
  │       → 调用 delivery-service HTTP API → { id:"P001", status:"运输中", ... }
  │     taskResults["1"] = JSON 结果
  │
  ├── 层级1: 执行任务2 (依赖 1 已完成)
  │     resolveArgs → executeTool("delivery_check_refund", {packageId:"P001"})
  │       → { canRefund: false, reason: "运输中不支持退款" }
  │     taskResults["2"] = JSON 结果
  │
  ├── 层级2: 执行任务3 (依赖 1,2 已完成)
  │     resolveArgs → executeTool("create_complaint", {packageId:"P001", ...})
  │     taskResults["3"] = JSON 结果
  │
  └── 返回 { "1": "...", "2": "...", "3": "..." }

节点4: aggregateAndOutput (src/graph/nodes.js:173)
  ├── 拼接所有结果:
  │     "任务1: {id:P001, status:运输中}"
  │     "任务2: {canRefund:false}"
  │     "任务3: {status:已受理}"
  ├── 调用 LLM:
  │     System: "你是一个结果聚合助手，将多个子任务结果汇总..."
  │     LLM 生成: "您的快递 P001 当前在运输中，位于北京分拣中心。
  │                退款检查结果：运输中暂不支持退款，建议联系快递员。
  │                投诉已受理，工单号 COMP1。"
  └── 更新 state: { finalOutput: "..." }
```

### Step 4: 返回给用户

```
graph.invoke() 返回最终 state
        │
        ▼
SSE 流式推送给浏览器: 
  event: progress → { type: "analyzing" }
  event: progress → { type: "analyzed", analysis: "..." }
  event: progress → { type: "decomposing" }
  event: progress → { type: "decomposed", tasks: [...] }
  event: progress → { type: "task_start", taskId: "1" }
  event: progress → { type: "task_done", taskId: "1", result: "..." }
  ...
  event: done → { finalOutput: "...", subTasks: [...] }
```

---

## 三、LangGraph 框架：Agent 的骨架

### 3.1 核心概念

LangGraph 把 Agent 建模为一个 **有向图**，每个节点是一个处理函数，边定义了节点间的流转关系。

```
你的 Agent = StateGraph(共享状态)
              ├── .addNode("名字", 处理函数)
              ├── .addEdge("from", "to")           ← 固定路由
              ├── .addConditionalEdges("from", 路由函数, {分支: 目标})
              └── .compile({ checkpointer })        ← 加上记忆
```

### 3.2 本项目图的拓扑结构

```
                        ┌──────────────┐
                        │  __start__   │
                        └──────┬───────┘
                               │ addEdge (固定)
                               ▼
                        ┌──────────────┐
                        │   analyze    │ ← analyzeIntent()
                        └──────┬───────┘
                               │ addConditionalEdges
                               │ shouldClarify(state)
                    ┌──────────┴──────────┐
                    │ needsClarify?        │
                    ▼                     ▼
              ┌──────┐           ┌──────────────┐
              │ END  │           │  decompose   │ ← decomposeWithDeps()
              └──────┘           └──────┬───────┘
                                       │ addEdge (固定)
                                       ▼
                                ┌──────────────┐
                                │   execute    │ ← executeDAGNode()
                                └──────┬───────┘
                                       │ addEdge (固定)
                                       ▼
                                ┌──────────────┐
                                │  aggregate   │ ← aggregateAndOutput()
                                └──────┬───────┘
                                       │ addEdge (固定)
                                       ▼
                                ┌──────────────┐
                                │     END      │
                                └──────────────┘
```

### 3.3 关键代码解读

**状态定义** (`src/graph/state.js`)：

```js
// Annotation.Root 定义所有节点共享的状态字段
// 每个节点返回一个 "部分状态"，LangGraph 自动合并
export const AgentState = Annotation.Root({
  userInput: Annotation({ default: () => "" }),       // 原始输入
  analysis: Annotation({ default: () => "" }),         // 意图分析结果
  needsClarify: Annotation({ default: () => false }),  // 是否需要追问
  subTasks: Annotation({ default: () => [] }),         // 拆解出的子任务
  taskResults: Annotation({ default: () => ({}) }),    // 子任务执行结果
  finalOutput: Annotation({ default: () => "" }),      // 最终输出
  messages: Annotation({                               // 多轮对话历史
    reducer: (curr, upd) => [...(curr || []), ...(upd || [])],  // 追加式合并
  }),
});
```

**图构建** (`src/graph/builder.js`)：

```js
export function buildGraph() {
  const workflow = new StateGraph(AgentState)
    .addNode("analyze", analyzeIntent)
    .addNode("decompose", decomposeWithDeps)
    .addNode("execute", executeDAGNode)
    .addNode("aggregate", aggregateAndOutput);

  workflow.addEdge("__start__", "analyze");             // 入口 → analyze

  workflow.addConditionalEdges("analyze", shouldClarify, {  // 条件分支
    clarify: END,       // 需要追问 → 直接结束 (等用户补充)
    decompose: "decompose",
  });

  workflow.addEdge("decompose", "execute");             // decompose → execute
  workflow.addEdge("execute", "aggregate");             // execute → aggregate
  workflow.addEdge("aggregate", END);                   // aggregate → 结束

  const checkpointer = new MemorySaver();               // 内存记忆（多轮对话）
  return workflow.compile({ checkpointer });
}
```

**条件路由**：

```js
function shouldClarify(state) {
  // 上一个节点 (analyzeIntent) 设置了 state.needsClarify
  if (state.needsClarify) return "clarify";   // → END
  return "decompose";                          // → 继续执行
}
```

### 3.4 为什么用 LangGraph 而不是自己写 if-else

| 自己写 if-else | LangGraph |
|----------------|-----------|
| 流程硬编码，改流程要改代码 | 图拓扑可配置，加节点/改路由只需改 builder.js |
| 状态管理靠全局变量 | 状态定义清晰，每个节点返回部分状态自动合并 |
| 没有记忆 | MemorySaver 自动保存/恢复会话状态（thread_id） |
| 没有可视化 | 图结构一目了然 |
| 难以测试单节点 | 每个节点是纯函数，可独立测试 |

---

## 四、子任务管理：从一句话到一个 DAG

这是整个 Agent 最核心的能力：**让 LLM 规划执行计划，再按计划执行**。

### 4.1 拆解（Decompose）

```
用户: "先搜一下最近AI新闻，然后抓取第一篇的全文，再帮我查北京天气"

        LLM 拆解 (decomposeWithDeps)
                │
                ▼
        ┌─────────────────────────────────────────────────────┐
        │ 任务1: 搜索AI新闻                                   │
        │   toolName: "web_search"                           │
        │   args: { query: "AI新闻" }                        │
        │   deps: []                           ← 无依赖       │
        ├─────────────────────────────────────────────────────┤
        │ 任务2: 抓取第一篇全文                               │
        │   toolName: "fetch_page"                           │
        │   args: { url: "$1.results[0].url" }  ← 引用任务1   │
        │   deps: ["1"]                        ← 依赖任务1    │
        ├─────────────────────────────────────────────────────┤
        │ 任务3: 查北京天气                                   │
        │   toolName: "weather_query"                        │
        │   args: { city: "北京" }                            │
        │   deps: []                           ← 无依赖       │
        └─────────────────────────────────────────────────────┘

        生成的 DAG:
              ┌──────┐     ┌──────┐
              │任务1  │     │任务3  │  ← 层级0: 并行执行
              └──┬───┘     └──────┘
                 │ $1.url
              ┌──▼───┐
              │任务2  │                ← 层级1: 等任务1完成
              └──────┘
```

### 4.2 DAG 执行器 (executeDAG)

```js
// src/graph/nodes.js:77 — 核心算法
async function executeDAG(subTasks, onProgress) {
  const taskResults = {};     // { taskId: resultJson }
  const completed = new Set();

  while (completed.size < subTasks.length) {
    // 找出当前层级：所有依赖都已完成的任务
    const ready = subTasks.filter(t =>
      !completed.has(t.id) && t.deps.every(depId => completed.has(depId))
    );

    // 当前层级的任务并行执行
    const levelResults = await Promise.all(
      ready.map(async (task) => {
        const resolvedArgs = resolveArgs(task.args, taskResults);
        // ↑ 把 "$1.userId" 替换成 taskResults["1"] 中解析出的 userId
        return executeTool(task.toolName, resolvedArgs);
      })
    );

    // 收集结果，标记完成
    for (const { id, result } of levelResults) {
      taskResults[id] = result;
      completed.add(id);
    }
  }
  return taskResults;
}
```

### 4.3 参数引用解析（链式调用的关键）

```js
// "$1.userId" → 从 taskResults["1"] 的 JSON 中提取 userId 字段
function resolveArgs(args, taskResults) {
  // args = { userId: "$1.userId", orderId: "$2.orderId" }
  // taskResults = { "1": '{"userId":"zhangsan"}', "2": '{"orderId":"ORD123"}' }
  //
  // → 替换后: { userId: "zhangsan", orderId: "ORD123" }
  for (const [key, value] of Object.entries(args)) {
    resolved[key] = value.replace(/\$(\d+)\.(\w+)/g, (_, taskId, field) => {
      const raw = taskResults[taskId];
      const parsed = JSON.parse(raw);
      return parsed[field] ?? raw;
    });
  }
}
```

### 4.4 LLM 如何学会拆解任务

关键在于 Prompt 模板（`data/prompts.json` 中的 `decomposeWithDeps`）：

```
你是一个任务拆解助手。根据用户意图和可用工具列表，将任务拆解为子任务。

## 可用工具及参数定义
{{tools}}              ← 运行时注入，包含每个工具的描述和 inputSchema

## 用户意图
{{analysis}}           ← 上一步 analyzeIntent 的输出

## 规则
- 每个子任务调用一个工具，id 用数字字符串
- deps 列出依赖的前置任务 id
- 引用上一任务结果用 "$任务id.字段名" 格式
- 严格按工具的 inputSchema 填写 args

严格返回 JSON 数组：[{"id":"1","description":"...","toolName":"...","args":{},"deps":[]}]
```

---

## 五、工具系统：Agent 的手和脚

工具是 Agent 与外部世界交互的唯一途径。本项目支持三种工具类型。

### 5.1 工具注册

所有工具定义在 `data/tools.json` 中：

```json
{
  "tools": [
    {
      "name": "web_search",           // 唯一标识
      "type": "mock",                 // mock | http
      "mockHandler": "webSearch",     // 关联到 mockHandlers.js 中的函数
      "inputSchema": {                // 参数 Schema（给 LLM 看的）
        "type": "object",
        "properties": {
          "query": { "type": "string", "description": "搜索关键词" }
        },
        "required": ["query"]
      }
    },
    {
      "name": "order_search",
      "type": "http",                 // HTTP 类型 — 调真实 API
      "http": {
        "method": "POST",
        "baseUrl": "http://localhost:3457",
        "path": "/api/complaint",
        "bodyMapping": "json"         // json | query | urlPath
      }
    }
  ]
}
```

### 5.2 工具执行流程

```
executeTool(toolName, args)
        │
        ├── tool.type === "mock"
        │     └── executeMockHandler(tool.mockHandler, args)
        │           └── MOCK_HANDLERS["webSearch"](args)  → 返回 JSON 字符串
        │
        ├── tool.type === "http"
        │     └── executeHttpTool(tool, args)
        │           ├── bodyMapping === "json"  → POST JSON body
        │           ├── bodyMapping === "query" → GET query params
        │           └── bodyMapping === "urlPath" → 替换 URL 中的 {{param}}
        │
        └── 返回结果字符串（统一 JSON 格式）
```

### 5.3 Mock Handler 示例

```js
// src/tools/mockHandlers.js
export const MOCK_HANDLERS = {
  weatherQuery: async (args) => {
    await sleep(200);  // 模拟网络延迟
    return JSON.stringify({
      city: args.city,
      temperature: "25°C",
      weather: "晴",
    });
  },
};
```

### 5.4 如何新增一个工具

```
① 在 mockHandlers.js 中实现处理函数
② 在 data/tools.json 中注册 (name + type + inputSchema + mockHandler/http)
③ 重启服务 或 通过 Admin API 热加载
④ LLM 下次拆解任务时就能自动使用这个工具
```

**热加载**：Admin 后台 → 工具管理 → 新增/编辑/删除 → 自动调用 `reloadTools()` 刷新缓存。

---

## 六、MCP：让 Agent 调用外部世界

### 6.1 MCP 是什么

MCP (Model Context Protocol) 是一个标准化协议，让 LLM 能通过统一接口调用外部工具和数据源。

```
┌──────────┐    JSON-RPC (stdio)    ┌──────────────┐    HTTP    ┌──────────┐
│  Claude   │◀─────────────────────▶│  MCP Bridge   │◀─────────▶│ REST API │
│  (Client) │   tools/list          │  (Server)     │   fetch   │ (Service)│
│           │   tools/call          │               │           │          │
└──────────┘                        └──────────────┘           └──────────┘
```

### 6.2 本项目的 MCP 架构

项目目录下有两个独立的微服务，各自提供 MCP Bridge：

```
ai-code/
├── .mcp.json                    ← Claude Code 的 MCP 配置
├── math-service/
│   ├── server.js                ← REST API (Express, port 3456)
│   └── mcp-bridge.js            ← MCP stdio bridge
├── delivery-service/
│   ├── server.js                ← REST API (Express, port 3457)
│   └── mcp-bridge.js            ← MCP stdio bridge (含 Agent Loop)
└── Agent-creater/               ← 本项目
    └── 工具系统通过 HTTP 调用上述服务
```

### 6.3 MCP Bridge 的实现

以 `delivery-service/mcp-bridge.js` 为例，它实现了两个层级：

**层级1：简单工具（单次 API 调用）**

```
Claude → tools/call { name: "delivery_query_package", arguments: {packageId:"P001"} }
         │
         ▼
mcp-bridge.js → apiCall("GET", "/api/package/P001") → delivery-service
         │
         ▼
返回 { id:"P001", status:"运输中", location:"北京分拣中心" }
```

**层级2：复合工具（内部 Agent Loop）**

这是本项目最精妙的设计 — MCP 工具内部可以有自己的 Agent 决策循环：

```
Claude → tools/call { name: "handle_delivery_issue",
           arguments: { userId:"zhangsan", userOriginal:"我要退款",
                        suspectedAction:"退款" } }
         │
         ▼
mcp-bridge.js → agentLoop(structuredInput)
         │
         ├── 第1步: 模型决策 → 调 query_user_packages
         │     → apiCall → { packages: [{id:"P001", status:"运输中"}] }
         │
         ├── 第2步: 模型决策 → 调 check_refund_eligibility
         │     → apiCall → { canRefund: false, reason: "运输中不支持退款" }
         │
         ├── 第3步: 模型决策 → 调 query_courier
         │     → apiCall → { name:"张师傅", phone:"13800001111" }
         │
         └── 第4步: 模型决策 → 调 done
               → finalReply: "您的快递P001正在运输中，暂不支持退款。
                  建议联系快递员张师傅(13800001111)沟通。"
```

关键代码结构：

```js
// delivery-service/mcp-bridge.js 的 Agent Loop
async function agentLoop(structuredInput) {
  const atomicTools = [
    { name: "query_user_packages", ... },
    { name: "check_refund_eligibility", ... },
    { name: "create_complaint", ... },
    { name: "done", ... },          // 特殊工具：标记结束
  ];

  const decisionRules = `你是快递客服处理路由。严格按规则：
    1. 没快递列表 → 调 query_user_packages
    2. 想退款且没检查 → 调 check_refund_eligibility
    3. ...`;

  for (let step = 0; step < 5; step++) {
    // 方案A: 调 Claude 做决策
    const resp = await callModel({ system: decisionRules, messages, tools: atomicTools });
    const toolCall = extractToolCall(resp);

    // 方案B: 纯规则引擎兜底 (没有 API Key 时)
    if (!toolCall) toolCall = ruleEngineFallback({ step, steps, ... });

    // 执行工具 → 调真实 REST API
    const result = await executeToolCall(toolCall);

    if (toolCall.name === "done") break;  // 结束条件
  }
  return { steps, finalReply };
}
```

### 6.4 两层 Agent 协作模型

```
┌─────────────────────────────────────────────────────────┐
│ 外层 Agent (Agent-Creater LangGraph)                     │
│                                                         │
│  职责: 意图分析 → 任务拆解 → DAG 执行 → 结果聚合        │
│  工具: web_search, weather_query, order_search, ...     │
│                                                         │
│  ┌─────────────────────────────────────────────────┐   │
│  │ 内层 Agent (delivery-service MCP Bridge)         │   │
│  │                                                 │   │
│  │  职责: 处理复杂的多步快递客服问题                │   │
│  │  工具: query_user_packages, check_refund,       │   │
│  │        create_complaint, done                   │   │
│  │  特点: 有自己的 Agent Loop + 规则引擎兜底       │   │
│  └─────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────┘
```

这种设计的优势：外层 Agent 不需要知道快递客服的复杂决策规则，只需要调用一个 `handle_delivery_issue` 复合工具，内层 Agent 自行完成多步推理。

---

## 七、Skill：注入领域知识

### 7.1 Skill 的本质

Skill = **一段高度结构化的系统提示词**，定义了：
- 角色身份（"你是一名资深客服专家"）
- 识别规则（5 种情绪 + 触发信号）
- 话术模板（愤怒/焦虑/失望/中性/满意）
- 输出格式约束（"只输出话术文本，不加前缀"）

### 7.2 Skill 的加载和执行

```
① 文件存储              ② 懒加载               ③ 注入 LLM
──────────────────────────────────────────────────────────
data/skills/            loadSkill("name")      llm.invoke([
  xxx.skill.md    →     { meta, body }   →      { role: "system", content: body },
                                                 { role: "user", content: ctx.content }
                                               ])
```

具体代码 (`src/gateway/mockAI.js`)：

```js
export async function generateReply(ctx) {
  const skillBody = await getSkillBody();  // 懒加载 + 缓存

  const resp = await llm.invoke([
    { role: "system", content: skillBody },  // ← Skill 作为系统提示词
    { role: "user", content: `客户消息：${ctx.content}\n历史：${history}` },
  ]);

  return { content: resp.content, priority: detectPriority(ctx.content) };
}
```

### 7.3 Skill 的两种使用模式

**模式 A：LLM 驱动**（最常用，需调 LLM）

```js
const { body } = await loadSkill("customer-service-responder");
const reply = await llm.invoke([{ role: "system", content: body }, ...]);
```

**模式 B：规则引擎**（不调 LLM，代码直接匹配 skill 规则）

```js
// mockAI.js 中的回退实现
function mockReply(ctx) {
  if (/垃圾|投诉|曝光/.test(ctx.content)) {
    return "非常抱歉...已升级为优先工单...";   // 匹配 skill 的愤怒模板
  }
  if (/急|马上|怎么办/.test(ctx.content)) {
    return "收到，马上帮您排查...";              // 匹配 skill 的焦虑模板
  }
  // ...
}
```

### 7.4 Skill 链式调用

```
客户消息 → Skill1 (情绪响应) → Skill2 (工单生成)

const rSkill = await loadSkill("customer-service-responder");
const tSkill = await loadSkill("ticket-creator");

const reply = await llm.invoke([{role:"system", content: rSkill.body}, ...]);
const ticket = await llm.invoke([
  {role:"system", content: tSkill.body},
  {role:"user", content: `安抚回复：${reply}\n原始消息：${msg}`}
]);
```

---

## 八、微信消息网关：Agent 的实时耳朵

### 8.1 架构

```
微信客户端 ←→ 网关程序(Bridge) ←HTTP→ Agent-Creater ←WebSocket→ 网关程序
                                  POST /api/messages      /ws/gateway
```

### 8.2 消息上行（微信 → Agent）

```
① 网关收到微信消息
② POST /api/messages { gateway_id, message_id, content, sender_name, ... }
         │
         ▼
③ routes.js: 鉴权 (Bearer Token) → 去重 → 存储 → 获取历史
         │
         ▼
④ mockAI.js: generateReply()
    ├── 加载 customer-service-responder skill
    ├── LLM 生成安抚回复（或规则引擎兜底）
    └── 返回 { content, priority }
         │
         ▼
⑤ pushReply(): 通过 WebSocket 推送回复给网关
    ├── 网关在线 → 实时推送 → 状态: pushed
    └── 网关离线 → 标记 push_failed → 网关重连后拉取
```

### 8.3 回复状态机

```
pending ──▶ pushed ──▶ sent     (成功)
                │
                └──▶ push_failed  (网关不在线)
                │
                └──▶ failed       (微信发送失败，网关 ACK 回传)
```

### 8.4 WebSocket 协议

```
网关 → 服务端:
  { type: "ping" }                          心跳
  { type: "ack", reply_id, status }         确认收到/发送结果
  { type: "send_report", stats }            发送统计

服务端 → 网关:
  { type: "pong" }                          心跳响应
  { reply_id, group_name, content, ... }    下行推送回复
```

---

## 九、实战：从头开发一个 Agent

### 场景：开发一个"餐厅推荐 Agent"

用户说："我想吃川菜，帮我推荐几家附近的，再查下明天天气适不适合出门"

### 第1步：定义工具

```json
// data/tools.json 新增
{
  "name": "restaurant_search",
  "displayName": "餐厅搜索",
  "description": "按菜系和位置搜索餐厅",
  "type": "http",
  "http": {
    "method": "GET",
    "baseUrl": "http://localhost:3458",
    "path": "/api/restaurants",
    "bodyMapping": "query"
  },
  "inputSchema": {
    "type": "object",
    "properties": {
      "cuisine": { "type": "string", "description": "菜系，如川菜/粤菜/日料" },
      "location": { "type": "string", "description": "位置，如朝阳区/海淀区" }
    },
    "required": ["cuisine"]
  }
}
```

### 第2步：创建 Skill（可选，如果是特定领域）

```markdown
# data/skills/restaurant-advisor.skill.md
---
name: restaurant-advisor
description: 餐厅推荐顾问，根据口味偏好和天气推荐餐厅
---

你是一个餐厅推荐顾问。规则：
1. 先确认用户口味偏好和位置
2. 调用餐厅搜索获取候选
3. 结合天气信息做推荐（雨天推荐近的，晴天推荐户外的）
4. 最终回复包含：餐厅名、评分、距离、为什么推荐
```

### 第3步：配置能力声明

```json
// data/capabilities.json 补充
{
  "supported": [..., "餐厅搜索与推荐"],
  "constraints": { "maxDAGDepth": 5 }
}
```

### 第4步：启动服务

```bash
# 1. 启动外部 API (如果有)
node restaurant-service/server.js    # port 3458

# 2. 启动 Agent
cd Agent-creater && npm start

# 3. 测试
curl -X POST http://localhost:5000/chat/stream \
  -H "Content-Type: application/json" \
  -d '{"message": "我想吃川菜，推荐几家附近的，查下明天天气"}'
```

### 第5步：观察 LLM 的拆解结果

LLM 会自动生成：

```json
[
  { "id": "1", "description": "搜索川菜餐厅", "toolName": "restaurant_search",
    "args": { "cuisine": "川菜" }, "deps": [] },
  { "id": "2", "description": "查明天天气", "toolName": "weather_query",
    "args": { "city": "北京" }, "deps": [] },
  { "id": "3", "description": "综合推荐", "toolName": "aggregate_custom",
    "args": { "restaurants": "$1.results", "weather": "$2" }, "deps": ["1", "2"] }
]
```

**LLM 自动理解了任务1和任务2可以并行，任务3依赖前两者。**

### 开发 Agent 的核心心智模型

```
┌──────────────────────────────────────────────────┐
│                                                  │
│  1. 定义能力边界 (capabilities.json)             │
│     └── Agent 能做什么 / 不能做什么              │
│                                                  │
│  2. 注册工具 (tools.json + apiTools.js)          │
│     └── Agent 的手和脚                           │
│                                                  │
│  3. 编写 Prompt (prompts.json)                   │
│     └── Agent 的思维方式                         │
│                                                  │
│  4. 构建图 (builder.js)                          │
│     └── Agent 的执行流程                         │
│                                                  │
│  5. (可选) 编写 Skill                            │
│     └── 注入领域知识                             │
│                                                  │
│  6. (可选) 接入 MCP                              │
│     └── 连接外部服务                             │
│                                                  │
│  7. 启动 → LLM 自动完成剩下的                    │
│                                                  │
└──────────────────────────────────────────────────┘
```

---

## 附录：文件速查

| 你想做什么 | 改哪个文件 |
|-----------|-----------|
| 新增工具 | `data/tools.json` + `src/tools/mockHandlers.js` |
| 修改 Agent 思考方式 | `data/prompts.json` |
| 修改 Agent 能做什么 | `data/capabilities.json` |
| 修改执行流程 | `src/graph/builder.js` |
| 新增处理节点 | `src/graph/nodes.js` |
| 新增领域知识 | `data/skills/xxx.skill.md` |
| 接入外部 API | `data/tools.json` (type: "http") |
| 接入 MCP 服务 | 创建 `xxx-service/mcp-bridge.js` → `.mcp.json` 注册 |
| 修改微信回复逻辑 | `src/gateway/mockAI.js` |
| 查看执行日志 | `data/logs/YYYY-MM-DD.jsonl` 或 Admin 后台 |
