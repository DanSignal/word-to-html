/**
 * 入口 — Web 服务模式（含 H5 交互界面 + 管理后台）/ CLI 模式
 *
 * 用法: node src/index.js          Web 服务 + H5 + Admin
 *       node src/index.js --cli    命令行交互模式
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph } from "./graph/builder.js";
import { createApiRouter, appendLog } from "./api/routes.js";
import {
  analyzeIntent,
  decomposeWithDeps,
  aggregateAndOutput,
  executeDAG,
} from "./graph/nodes.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const publicDir = join(__dirname, "..", "public");

// ── 简易会话状态（SSE 流式端点用）──
const sessions = new Map();

function sseWrite(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// ── Web 服务 ──

async function runServer() {
  const express = (await import("express")).default;
  const graph = buildGraph();

  const app = express();
  app.use(express.json());
  app.use(express.static(publicDir));

  // REST API（Admin 后台用）
  app.use("/api", createApiRouter());

  // 普通对话接口（兜底）
  app.post("/chat", async (req, res) => {
    const { message, session_id } = req.body;
    const threadId = session_id || randomUUID().slice(0, 8);

    const initial = { userInput: message || "", messages: [] };
    const config = { configurable: { thread_id: threadId } };

    try {
      const result = await graph.invoke(initial, config);
      res.json({
        session_id: threadId,
        needsClarify: result.needsClarify || false,
        clarifyQuestion: result.clarifyQuestion || "",
        subTasks: result.subTasks || [],
        taskResults: result.taskResults || {},
        finalOutput: result.finalOutput || "",
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // SSE 流式对话接口（实时推送执行进度 + 记录日志）
  app.post("/chat/stream", async (req, res) => {
    const { message, session_id } = req.body;
    const threadId = session_id || randomUUID().slice(0, 8);
    const startTime = Date.now();

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    let state = sessions.get(threadId) || { userInput: "", messages: [] };
    state.userInput = message || "";

    const emit = (event, data) => {
      try { sseWrite(res, event, data); } catch {}
    };

    // 日志条目
    const logEntry = {
      time: new Date().toISOString(),
      sessionId: threadId,
      userInput: message,
      status: "error",
      elapsedMs: 0,
      detail: "",
    };

    try {
      // ── 第1步：意图分析 ──
      emit("progress", { type: "analyzing" });
      const aResult = await analyzeIntent(state);
      state = { ...state, ...aResult };
      sessions.set(threadId, state);

      emit("progress", {
        type: "analyzed",
        analysis: state.analysis,
        needsClarify: state.needsClarify,
        clarifyQuestion: state.clarifyQuestion,
      });

      if (state.needsClarify) {
        logEntry.status = "clarify";
        logEntry.elapsedMs = Date.now() - startTime;
        logEntry.detail = `分析结果: 需追问\n追问: ${state.clarifyQuestion}`;
        await appendLog(logEntry);
        emit("done", { session_id: threadId, needsClarify: true, clarifyQuestion: state.clarifyQuestion });
        res.end();
        return;
      }

      // ── 第2步：拆解子任务 ──
      emit("progress", { type: "decomposing" });
      const dResult = await decomposeWithDeps(state);
      state = { ...state, ...dResult };
      sessions.set(threadId, state);

      const tasks = state.subTasks || [];
      emit("progress", {
        type: "decomposed",
        tasks: tasks.map((t) => ({ id: t.id, description: t.description, toolName: t.toolName, deps: t.deps })),
      });

      // ── 第3步：DAG 分层执行（带逐任务进度）──
      const taskResults = await executeDAG(tasks, (evt) => {
        emit("progress", evt);
      });
      state.taskResults = taskResults;
      sessions.set(threadId, state);

      // ── 第4步：聚合输出 ──
      emit("progress", { type: "aggregating" });
      const aggResult = await aggregateAndOutput(state);
      state = { ...state, ...aggResult };
      sessions.set(threadId, state);

      emit("progress", { type: "aggregated" });

      logEntry.status = "success";
      logEntry.elapsedMs = Date.now() - startTime;
      logEntry.detail = `分析: ${state.analysis}\n拆解: ${tasks.length} 个任务\n执行结果: ${Object.entries(taskResults).map(([k,v]) => `任务${k}=${typeof v === "string" ? v.slice(0, 120) : ""}`).join("; ")}\n最终输出: ${state.finalOutput?.slice(0, 200)}`;
      await appendLog(logEntry);

      emit("done", {
        session_id: threadId,
        finalOutput: state.finalOutput,
        subTasks: tasks.map((t) => ({ id: t.id, description: t.description, toolName: t.toolName, deps: t.deps })),
        taskResults: state.taskResults,
      });
    } catch (e) {
      logEntry.status = "error";
      logEntry.elapsedMs = Date.now() - startTime;
      logEntry.detail = e.message;
      await appendLog(logEntry);
      emit("error", { message: e.message });
    }

    res.end();
  });

  // Admin 页面
  app.get("/admin", (_req, res) => {
    res.sendFile(join(publicDir, "admin.html"));
  });

  // 兜底：返回 H5
  app.get("*", (_req, res) => {
    res.sendFile(join(publicDir, "index.html"));
  });

  const port = parseInt(process.env.PORT) || 5000;
  app.listen(port, () => {
    console.log(`🚀 Agent-Creater 已启动 → http://localhost:${port}`);
    console.log(`🔧 管理后台 → http://localhost:${port}/admin`);
  });
}

// ── 命令行交互 ──

async function runCLI() {
  const readline = await import("node:readline");
  const graph = buildGraph();
  let threadId = randomUUID().slice(0, 8);

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  console.log("=".repeat(50));
  console.log("Agent-Creater 已启动（DeepSeek 驱动）");
  console.log("输入 quit 退出，输入 reset 重置会话");
  console.log("=".repeat(50));

  const ask = () =>
    new Promise((resolve) => rl.question("\n🧑 大人: ", resolve));

  while (true) {
    const userInput = (await ask()).trim();
    if (!userInput) continue;
    if (userInput === "quit") break;
    if (userInput === "reset") {
      threadId = randomUUID().slice(0, 8);
      console.log(`🔄 会话已重置 (id=${threadId})`);
      continue;
    }

    const initial = { userInput, messages: [] };
    const config = { configurable: { thread_id: threadId } };

    console.log("🤔 分析中...");
    let result;
    try {
      result = await graph.invoke(initial, config);
    } catch (e) {
      console.log(`❌ 执行出错: ${e.message}`);
      continue;
    }

    if (result.needsClarify) {
      console.log(`❓ 波比追问: ${result.clarifyQuestion}`);
      continue;
    }

    console.log("\n" + "─".repeat(50));
    const tasks = result.subTasks || [];
    console.log(`📊 拆解出 ${tasks.length} 个子任务：`);
    for (const t of tasks) {
      const depsStr = t.deps.length ? ` (依赖: ${t.deps.join(", ")})` : "";
      console.log(`  • ${t.description} → ${t.toolName}${depsStr}`);
    }

    console.log(`\n✅ 最终输出：\n${result.finalOutput || "(空)"}`);
    console.log("─".repeat(50));
  }

  rl.close();
  console.log("👋 波比退出啦～");
}

// ── 主入口 ──

if (!process.env.DEEPSEEK_API_KEY) {
  console.log("⚠️  请先设置 DEEPSEEK_API_KEY 环境变量（或在 .env 文件中配置）");
  process.exit(1);
}

if (process.argv.includes("--cli")) {
  runCLI();
} else {
  runServer();
}
