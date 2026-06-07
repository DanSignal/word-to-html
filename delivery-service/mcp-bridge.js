const http = require("http");

const BASE_URL = process.env.DELIVERY_API_URL || "http://localhost:3457";
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || "";

// ==================== HTTP 调用层 ====================

function apiCall(method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const payload = body ? JSON.stringify(body) : "{}";

    const options = {
      method,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      headers: { "Content-Type": "application/json" },
    };

    const req = http.request(options, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        try { resolve(JSON.parse(data)); } catch { resolve({ raw: data }); }
      });
    });

    req.on("error", reject);
    if (method !== "GET") req.write(payload);
    req.end();
  });
}

// ==================== 内层模型调用 ====================

async function callModel({ system, messages, tools }) {
  if (!ANTHROPIC_KEY) {
    // 没有 Key 时不调模型，走纯规则引擎（兜底）
    return null;
  }

  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": ANTHROPIC_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-6",
      max_tokens: 1024,
      system,
      messages,
      tools: tools || [],
    }),
  });

  const data = await resp.json();

  // 检查是否有错误
  if (data.error) {
    process.stderr.write(`[model error] ${JSON.stringify(data.error)}\n`);
    return null;
  }

  return data;
}

// ==================== Agent Loop（内层执行） ====================

async function agentLoop(structuredInput) {
  const { userId, userOriginal, contextSummary, suspectedAction, knownFacts } = structuredInput;

  // 收集每一步的结果
  const steps = [];
  let finalResult = null;

  // 上下文作为消息起点
  let messages = [
    {
      role: "user",
      content: `以下是一个已分析的客服请求：
- 用户ID: ${userId}
- 用户原话: "${userOriginal}"
- 对话背景: ${contextSummary || "无"}
- 推测意图: ${suspectedAction || "未确定"}
- 已确认事实: ${(knownFacts || []).join("，") || "无"}

请根据决策规则逐步处理。`,
    },
  ];

  // 可用原子工具
  const atomicTools = [
    {
      name: "query_user_packages",
      description: "查询用户的所有快递，返回快递列表及其当前状态",
      input_schema: {
        type: "object",
        properties: { userId: { type: "string" } },
        required: ["userId"],
      },
    },
    {
      name: "check_refund_eligibility",
      description: "检查某个快递是否可退款",
      input_schema: {
        type: "object",
        properties: { packageId: { type: "string" } },
        required: ["packageId"],
      },
    },
    {
      name: "query_courier",
      description: "查询快递员信息（姓名、电话、评分）",
      input_schema: {
        type: "object",
        properties: { courierId: { type: "string" } },
        required: ["courierId"],
      },
    },
    {
      name: "create_complaint",
      description: "创建投诉工单",
      input_schema: {
        type: "object",
        properties: {
          packageId: { type: "string" },
          courierId: { type: "string" },
          reason: { type: "string" },
          userId: { type: "string" },
        },
        required: ["packageId", "reason", "userId"],
      },
    },
    {
      name: "done",
      description: "任务完成，返回最终回复",
      input_schema: {
        type: "object",
        properties: {
          summary: { type: "string", description: "给用户的最终回复" },
        },
        required: ["summary"],
      },
    },
  ];

  // 决策规则（系统提示）
  const decisionRules = `你是一个快递客服处理路由。严格按以下规则执行，不要跳过步骤。

## 决策规则（按优先级）

1. 如果已知事实和上下文中没有快递列表 → 调 query_user_packages
2. 如果意图是"退款"且已知快递ID但未检查退款资格 → 调 check_refund_eligibility
3. 如果退款检查返回 canRefund=false 且建议联系快递员 → 调 query_courier
4. 如果退款检查返回 canRefund=true → "告诉用户可退款并说明原因，询问是否确认退款"
5. 如果意图是"投诉快递员" → 调 create_complaint（reason 从上下文提取）
6. 如果意图是"查快递"且有快递列表 → 直接汇总告诉用户
7. 如果以上都不满足或已完成所有步骤 → 调 done 返回最终回复

## 规则
- 每一步只能调一个工具
- 最多5步
- 不要凭空编造数据
- 调完 done 后循环结束
- 最终回复要自然，像真人客服`;

  for (let step = 0; step < 5; step++) {
    process.stderr.write(`\n[AgentLoop] 第 ${step + 1} 步...\n`);

    // === 方案A：调模型做决策 ===
    let toolCall = null;

    if (ANTHROPIC_KEY) {
      const resp = await callModel({
        system: decisionRules,
        messages,
        tools: atomicTools,
      });

      if (resp && resp.content) {
        const toolBlock = resp.content.find((c) => c.type === "tool_use");
        if (toolBlock) {
          toolCall = { name: toolBlock.name, arguments: toolBlock.input };
          // 把 assistant 消息追加到历史
          messages.push({ role: "assistant", content: resp.content });
        } else {
          // 模型返回纯文本，视为结束
          const textBlock = resp.content.find((c) => c.type === "text");
          finalResult = textBlock?.text || "处理完成";
          break;
        }
      }
    }

    // === 方案B：纯规则引擎兜底（没有 API Key 时走这里） ===
    if (!toolCall) {
      toolCall = ruleEngineFallback({ step, steps, suspectedAction, userId, structuredInput });
      if (!toolCall) break; // 规则引擎也不知道干什么了
    }

    // === 执行工具调用（调真实 API） ===
    const apiResult = await executeToolCall(toolCall);
    steps.push({ step: step + 1, tool: toolCall.name, input: toolCall.arguments, output: apiResult });

    process.stderr.write(`  → 调用: ${toolCall.name}(${JSON.stringify(toolCall.arguments)})\n`);
    process.stderr.write(`  → 结果: ${JSON.stringify(apiResult).substring(0, 100)}...\n`);

    // 如果调了 done，结束
    if (toolCall.name === "done") {
      finalResult = (apiResult && apiResult.summary) || toolCall.arguments.summary;
      break;
    }

    // 把工具结果追加到消息历史
    if (ANTHROPIC_KEY) {
      messages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: messages[messages.length - 1].content.find((c) => c.type === "tool_use")?.id || "",
            content: JSON.stringify(apiResult),
          },
        ],
      });
    }
  }

  // 如果模型没返回 finalResult，用规则引擎生成
  if (!finalResult) {
    finalResult = generateFallbackReply(steps, structuredInput);
  }

  return {
    steps,                                // 每一步的详细记录
    finalReply: finalResult,              // 最终回复
    structuredInput,                      // 原始输入（可用于上层验证）
  };
}

// ==================== 规则引擎兜底 ====================

function ruleEngineFallback({ step, steps, suspectedAction, userId }) {
  const alreadyDone = steps.map((s) => s.tool);

  // 规则1：先查快递列表
  if (!alreadyDone.includes("query_user_packages")) {
    return { name: "query_user_packages", arguments: { userId } };
  }

  const pkgResult = steps.find((s) => s.tool === "query_user_packages");
  const packages = pkgResult?.output?.packages || [];

  // 规则2：如果要退款，且还没查退款资格
  if (suspectedAction === "退款" && packages.length > 0) {
    const firstPkgId = packages[0].id;
    if (!alreadyDone.includes("check_refund_eligibility")) {
      return { name: "check_refund_eligibility", arguments: { packageId: firstPkgId } };
    }

    const refundCheck = steps.find((s) => s.tool === "check_refund_eligibility");
    if (refundCheck?.output?.canRefund === false && refundCheck?.output?.nextStep === "query_courier") {
      const courier = packages.find((p) => p.id === firstPkgId);
      if (courier?.courierId && !alreadyDone.includes("query_courier")) {
        return { name: "query_courier", arguments: { courierId: courier.courierId } };
      }
    }
  }

  // 规则3：如果要投诉
  if (suspectedAction === "投诉快递员" && packages.length > 0) {
    if (!alreadyDone.includes("create_complaint")) {
      const pkg = packages[0];
      return {
        name: "create_complaint",
        arguments: {
          packageId: pkg.id,
          courierId: pkg.courierId || "",
          reason: "用户投诉",
          userId,
        },
      };
    }
  }

  // 没匹配到规则，结束
  return { name: "done", arguments: { summary: generateFallbackReply(steps, { suspectedAction, userId }) } };
}

function generateFallbackReply(steps, input) {
  const pkgResult = steps.find((s) => s.tool === "query_user_packages");
  if (pkgResult?.output?.packages) {
    return pkgResult.output.packages
      .map((p) => `快递 ${p.id}：${p.status}（${p.location}）`)
      .join("\n");
  }
  return "已收到您的请求，正在为您处理。";
}

// ==================== 执行原子工具 ====================

async function executeToolCall({ name, arguments: args }) {
  switch (name) {
    case "query_user_packages":
      return apiCall("GET", `/api/packages?userId=${encodeURIComponent(args.userId)}`);
    case "check_refund_eligibility":
      return apiCall("GET", `/api/package/${args.packageId}/refund-check`);
    case "query_courier":
      return apiCall("GET", `/api/courier/${args.courierId}`);
    case "create_complaint":
      return apiCall("POST", "/api/complaint", args);
    case "done":
      return { summary: args.summary };
    default:
      return { error: `Unknown tool: ${name}` };
  }
}

// ==================== MCP 协议层 ====================

process.stdin.setEncoding("utf-8");

let buffer = "";

process.stdin.on("data", async (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop();

  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      await handleMessage(msg);
    } catch {}
  }
});

async function handleMessage(msg) {
  const { id, method, params } = msg;

  switch (method) {
    case "initialize":
      send({
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "delivery-service", version: "1.0.0" },
        },
      });
      break;

    case "notifications/initialized":
      break;

    case "tools/list":
      send({
        id,
        result: {
          tools: [
            // ===== 简单工具（单次 API 调用） =====
            {
              name: "delivery_query_package",
              description:
                "查询单个快递状态。用于用户已知快递单号的场景。如需处理复杂的多步客服问题（退款/投诉/催件），请用 handle_delivery_issue",
              inputSchema: {
                type: "object",
                properties: { packageId: { type: "string", description: "快递单号" } },
                required: ["packageId"],
              },
            },
            {
              name: "delivery_query_packages",
              description:
                "查询用户的所有快递列表（按 userId）。用于用户问「我的快递到哪了」等场景。如需处理复杂的多步客服问题，请用 handle_delivery_issue",
              inputSchema: {
                type: "object",
                properties: { userId: { type: "string", description: "用户ID" } },
                required: ["userId"],
              },
            },
            // ===== 复合工具（内部 Agent Loop） =====
            {
              name: "handle_delivery_issue",
              description:
                "【推荐优先使用】处理复杂的快递客服问题。自动完成多步查询+决策（查快递→退款检查→联系快递员→投诉）。适用场景：退款申请、投诉快递员、催件、或任何需要多步处理的客服问题。传入结构化上下文可获得最佳效果",
              inputSchema: {
                type: "object",
                properties: {
                  userId: {
                    type: "string",
                    description: "用户ID，必填",
                  },
                  userOriginal: {
                    type: "string",
                    description: "用户原始问题的原文，尽量保持原样传入",
                  },
                  contextSummary: {
                    type: "string",
                    description: "当前对话背景摘要。例如：'用户之前问了快递单号P001，已被告知运输中，现在想退款'",
                  },
                  suspectedAction: {
                    type: "string",
                    description: "推测用户意图，可选值：查快递 / 退款 / 投诉快递员 / 催件 / 未确定",
                  },
                  knownFacts: {
                    type: "array",
                    items: { type: "string" },
                    description: "从对话中已确认的事实列表。例如：['用户是zhangsan', '快递单号是P001', '已超过预计送达时间2天']",
                  },
                },
                required: ["userId", "userOriginal"],
              },
            },
          ],
        },
      });
      break;

    case "tools/call":
      await handleToolCall(id, params);
      break;
  }
}

async function handleToolCall(id, params) {
  const { name, arguments: args } = params;
  const ts = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  process.stderr.write(`[${ts}] 🔧 tools/call: ${name}\n`);

  try {
    let result;

    switch (name) {
      case "delivery_query_package":
        result = await apiCall("GET", `/api/package/${args.packageId}`);
        break;
      case "delivery_query_packages":
        result = await apiCall("GET", `/api/packages?userId=${encodeURIComponent(args.userId)}`);
        break;
      case "handle_delivery_issue":
        // ==== 复合工具走 Agent Loop ====
        result = await agentLoop(args);
        break;
      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    send({ id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } });
  } catch (err) {
    send({
      id,
      result: { content: [{ type: "text", text: `错误: ${err.message}` }], isError: true },
    });
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

process.stderr.write(`🔌 delivery-service MCP Bridge 已启动\n   API 地址: ${BASE_URL}\n   Agent Loop: ${ANTHROPIC_KEY ? "模型决策" : "纯规则引擎"}\n`);
