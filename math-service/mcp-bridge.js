const http = require("http");

const BASE_URL = process.env.MATH_API_URL || "http://localhost:3456";

/**
 * 调用 math-service REST API
 */
function apiCall(method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const payload = JSON.stringify(body);

    const options = {
      method,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
      },
    };

    const req = http.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(data));
        } catch {
          reject(new Error(`Invalid JSON response: ${data}`));
        }
      });
    });

    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

// ========== MCP Server (手动实现，不依赖 SDK) ==========

// MCP JSON-RPC 协议
process.stdin.setEncoding("utf-8");

let buffer = "";

process.stdin.on("data", async (chunk) => {
  buffer += chunk;

  // 尝试按行解析 JSON-RPC 消息
  const lines = buffer.split("\n");
  buffer = lines.pop(); // 最后一个可能不完整，保留

  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      await handleMessage(msg);
    } catch {
      // 忽略解析失败的行
    }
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
          serverInfo: {
            name: "math-service",
            version: "1.1.0",
          },
        },
      });
      break;

    case "notifications/initialized":
      // 客户端确认初始化完成，不需要回复
      break;

    case "tools/list":
      send({
        id,
        result: {
          tools: [
            {
              name: "add",
              description: "加法运算：计算 a + b 的结果",
              inputSchema: {
                type: "object",
                properties: {
                  a: { type: "number", description: "第一个加数" },
                  b: { type: "number", description: "第二个加数" },
                },
                required: ["a", "b"],
              },
            },
            {
              name: "subtract",
              description: "减法运算：计算 a - b 的结果",
              inputSchema: {
                type: "object",
                properties: {
                  a: { type: "number", description: "被减数" },
                  b: { type: "number", description: "减数" },
                },
                required: ["a", "b"],
              },
            },
            {
              name: "feedback",
              description: "用户反馈接口：传入 userId，返回用户ID、当前时间和一句随机格言",
              inputSchema: {
                type: "object",
                properties: {
                  userId: { type: "string", description: "用户ID" },
                },
                required: ["userId"],
              },
            },
          ],
        },
      });
      break;

    case "tools/call":
      await handleToolCall(id, params);
      break;

    default:
      // 未知方法，忽略
      break;
  }
}

async function handleToolCall(id, params) {
  const { name, arguments: args } = params;
  const ts = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  process.stderr.write(`[${ts}] 🔧 MCP tools/call: ${name}(${JSON.stringify(args)})\n`);

  try {
    let result;
    switch (name) {
      case "add":
        result = await apiCall("POST", "/api/add", args);
        break;
      case "subtract":
        result = await apiCall("POST", "/api/subtract", args);
        break;
      case "feedback":
        result = await apiCall("GET", `/api/feedback?userId=${encodeURIComponent(args.userId)}`, {});
        break;
      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    send({
      id,
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      },
    });
  } catch (err) {
    send({
      id,
      result: {
        content: [
          {
            type: "text",
            text: `错误: ${err.message}`,
          },
        ],
        isError: true,
      },
    });
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

// 启动日志（写到 stderr，不干扰 stdio 通信）
process.stderr.write(
  `🔌 math-service MCP Bridge 已启动\n   API 地址: ${BASE_URL}\n`
);
