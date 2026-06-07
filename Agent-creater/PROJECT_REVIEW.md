# Agent-Creater 项目评价

> 从架构设计、代码实现、鲁棒性、可测试性、学习价值五个维度客观评价

---

## 值得学习的点

### 1. 架构分层清晰

```
表达层 (HTTP/WS/SSE/CLI) → 编排层 (LangGraph) → 执行层 (工具系统) → 外部服务 (MCP)
```

每层职责单一，换任何一层不影响其他。比如把 DeepSeek 换成 Claude，只改 `config.js` 的 `getLLM()`。把 HTTP 工具换成 MCP 工具，只改 `apiTools.js` 的 `executeTool` 分支。

### 2. DAG 拆解 + 分层并行执行 — 真 Agent 的核心

多数"Agent 教程"只是 `while True: llm.call(tools)` 循环。这个项目做到了 **LLM 先规划再执行**，并且自动识别并行机会。`executeDAG()` 不到 50 行，但正确实现了拓扑排序分层执行 + `$taskId.field` 参数引用解析，比 LangChain 的 AgentExecutor 更可控。

### 3. 两层 Agent 协作模型

外层（LangGraph）做宏观规划，内层（MCP Bridge 的 Agent Loop）做领域内多步推理。这种设计让复杂领域逻辑不污染外层图拓扑。`delivery-service/mcp-bridge.js` 的 `agentLoop` 是全文最精妙的一段代码——模型决策 + 规则引擎兜底双路径，工具调用结果追加回消息历史。

### 4. MCP Bridge 手写实现

没有依赖 `@modelcontextprotocol/sdk`，用 200 行自己实现了完整的 MCP JSON-RPC 协议（initialize → tools/list → tools/call）。对理解 MCP 协议本质非常有价值。

### 5. Skill 机制设计简洁有效

把领域知识从代码中抽离为 `.skill.md` 文件，frontmatter 存元数据 + body 作系统提示词。加载器带内存缓存 + 热重载 API。比把提示词硬编码在代码里高了两个档次。

### 6. 工具注册表是数据驱动的

`tools.json` 定义工具的 Schema + 执行方式，新增工具不需要改任何 JS 代码（除非是 mock handler）。LLM 通过 `getToolsDescription()` 自动感知工具变更。

### 7. SSE 流式推送执行进度

`/chat/stream` 端点实时推送 analyze → decompose → task_start/task_done → aggregate 每个阶段的进度。用户体验好，也方便调试。

---

## 做得不够好的点

### 1. DAG 执行器没有超时和重试机制

```js
// src/graph/nodes.js — 当前实现
const levelResults = await Promise.all(
  ready.map(async (task) => {
    const result = await executeTool(task.toolName, resolvedArgs);  // 无超时保护
    return { id: task.id, result };
  })
);
```

`capabilities.json` 里定义了 `totalTimeoutMs: 60000`，但 `executeDAG` 根本没读这个配置。一个工具卡住，整个 Agent 就 hang 了。应该加 `Promise.race` 超时 + 可配置重试次数。

### 2. LLM 输出解析太脆弱

```js
// src/graph/nodes.js — analyzeIntent 的解析
try {
  result = JSON.parse(response.content.trim());
} catch {
  result = { needsClarify: false, clarifyQuestion: "", analysis: response.content };
}
```

LLM 返回非 JSON 就直接把整段文本当 analysis，不做任何 retry 或格式修正。实践中 DeepSeek 经常在 JSON 外面包 markdown 代码块、加注释、或者少逗号。应该用正则提取 + 重试机制。

`decomposeWithDeps` 更危险——解析失败直接返回 `[]` 空数组，用户看到的就是"拆解出 0 个子任务"，完全不知道为什么失败。

### 3. 工具执行结果是纯字符串，丢失类型信息

```js
// executeTool 返回 string，taskResults 是 { taskId: string }
// 聚合时 LLM 看到的是字符串拼接
const resultsStr = Object.entries(state.taskResults)
  .map(([id, result]) => `- 任务${id}: ${result}`)
  .join("\n");
```

所有工具结果被 `JSON.stringify` 成字符串，又在聚合时拼回文本。中间丢失了结构化信息，LLM 聚合时需要重新"理解"这个字符串。更好的做法是保留结构化对象。

### 4. 图拓扑缺少错误恢复路径

```
analyze → decompose → execute → aggregate → END
```

这条线路上任何一个节点抛异常，整个请求就 500 了。没有：
- **retry 节点**：LLM 调用失败时退避重试
- **fallback 节点**：工具执行失败时的降级路径
- **human-in-the-loop**：关键决策点暂停等人确认

对比 `delivery-service/mcp-bridge.js` 里的 Agent Loop，那边倒是有 `try/catch` + 规则引擎兜底。外层 LangGraph 反而没有。

### 5. 网关模块和 Agent 模块是"拼接"而非"融合"

`src/gateway/` 的微信消息处理完全绕过了 LangGraph 图：

```
微信消息 → gateway/routes.js → mockAI.js → 直接回微信
                                   ↓
                         完全不经过 LangGraph 的
                         analyze → decompose → execute → aggregate 流程
```

这意味着微信消息只能做简单的文本回复，无法享受 Agent 的任务拆解和工具调用能力。理想设计应该是微信消息也走 `graph.invoke()`，通过 Skill 机制选择不同的系统提示词。

### 6. Skill 和 Agent 图没有打通

`customer-service-responder` skill 只在 `gateway/mockAI.js` 里用。如果想写一个 skill 让它在 Agent 图的 analyze 阶段生效（比如"分析意图时优先判断是否为投诉类消息"），做不到。Skill 加载器和图节点之间没有关联机制。

### 7. 工具注册在 JSON，但 Handler 硬编码在代码里

```js
// tools.json 里定义 mockHandler: "webSearch"
// 但实际函数在 src/tools/mockHandlers.js 硬编码字典里
export const MOCK_HANDLERS = {
  webSearch: async (args) => { ... },
  fetchPage: async (args) => { ... },
  ...
};
```

新增一个 mock 工具需要同时改 JSON 和 JS。应该做成动态注册：从 `tools.json` 的 `mockHandler` 字段自动映射到函数，或约定文件名自动加载。

### 8. 没有测试

`package.json` 里没有 test script，整个项目没有一行测试代码。核心逻辑如 `resolveArgs`、`executeDAG`、`parseFrontmatter` 都是纯函数，非常适合单元测试但没写。在生产环境跑 LLM 调用的 Agent 如果没有对确定性逻辑的测试覆盖，改一行 Prompt 都可能悄悄炸掉。

---

## 评分总览

| 维度 | 评分 | 说明 |
|------|------|------|
| 架构设计 | ⭐⭐⭐⭐ | 两层 Agent + DAG 执行 + 数据驱动工具，思路清晰 |
| 代码实现 | ⭐⭐⭐ | 核心逻辑干净，但边界条件处理偏乐观 |
| MCP 集成 | ⭐⭐⭐⭐ | 手写协议栈，对理解 MCP 本质非常有价值 |
| Skill 机制 | ⭐⭐⭐ | 设计方向对，但和 Agent 图的集成还不够深 |
| 鲁棒性 | ⭐⭐ | 缺超时/重试/降级/错误恢复路径 |
| 可测试性 | ⭐ | 没有测试，纯靠手动验证 |
| 学习价值 | ⭐⭐⭐⭐⭐ | 麻雀虽小五脏俱全，是很好的 Agent 教学项目 |

**最大亮点**：两层 Agent 模型 + DAG 规划执行的架构，在同类开源项目中少见。

**最需要补的**：错误处理链路（超时/重试/降级），以及把网关模块和 Agent 图真正打通。
