/**
 * REST API 路由 — 供 Admin UI 使用
 * /api/tools, /api/capabilities, /api/prompts, /api/settings, /api/logs
 */
import { Router } from "express";
import {
  getTools, getTool, saveTools,
  getCapabilities, saveCapabilities,
  getPrompts, savePrompts,
  getSettings, saveSettings,
  refreshAll,
} from "../data/loader.js";
import { reloadTools } from "../tools/apiTools.js";
import { readFile, writeFile, readdir, mkdir, unlink, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { executeTool } from "../tools/apiTools.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, "..", "..", "data");

export function createApiRouter() {
  const router = Router();

  // ── 工具管理 ──

  // 获取全部工具
  router.get("/tools", async (_req, res) => {
    try {
      const tools = await getTools();
      res.json({ tools });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // 新增工具
  router.post("/tools", async (req, res) => {
    try {
      const tools = await getTools();
      const newTool = req.body;

      // 基础校验
      if (!newTool.name || !newTool.description) {
        return res.status(400).json({ error: "name 和 description 为必填字段" });
      }
      if (tools.find((t) => t.name === newTool.name)) {
        return res.status(409).json({ error: `工具 ${newTool.name} 已存在` });
      }

      tools.push(normalizeTool(newTool));
      await saveTools(tools);
      await reloadTools();
      refreshAll();
      res.status(201).json({ tool: newTool });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // 更新工具
  router.put("/tools/:name", async (req, res) => {
    try {
      const tools = await getTools();
      const idx = tools.findIndex((t) => t.name === req.params.name);
      if (idx === -1) {
        return res.status(404).json({ error: `工具 ${req.params.name} 不存在` });
      }

      tools[idx] = { ...tools[idx], ...normalizeTool(req.body) };
      if (req.body.name && req.body.name !== req.params.name) {
        // 名称变更 — 检查新名称不冲突
        if (tools.find((t, i) => i !== idx && t.name === req.body.name)) {
          return res.status(409).json({ error: `工具 ${req.body.name} 已存在` });
        }
        tools[idx].name = req.body.name;
      }

      await saveTools(tools);
      await reloadTools();
      refreshAll();
      res.json({ tool: tools[idx] });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // 删除工具
  router.delete("/tools/:name", async (req, res) => {
    try {
      const tools = await getTools();
      const idx = tools.findIndex((t) => t.name === req.params.name);
      if (idx === -1) {
        return res.status(404).json({ error: `工具 ${req.params.name} 不存在` });
      }

      tools.splice(idx, 1);
      await saveTools(tools);
      await reloadTools();
      refreshAll();
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // 测试调用工具
  router.post("/tools/:name/test", async (req, res) => {
    try {
      const tool = await getTool(req.params.name);
      if (!tool) {
        return res.status(404).json({ error: `工具 ${req.params.name} 不存在` });
      }

      const args = req.body.args || {};
      const start = Date.now();
      const result = await executeTool(tool.name, args);
      const elapsed = Date.now() - start;

      res.json({ args, result, elapsedMs: elapsed });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── 能力声明 ──

  router.get("/capabilities", async (_req, res) => {
    try {
      res.json(await getCapabilities());
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  router.put("/capabilities", async (req, res) => {
    try {
      const data = {
        supported: req.body.supported || [],
        unsupported: req.body.unsupported || [],
        constraints: req.body.constraints || {},
      };
      await saveCapabilities(data);
      refreshAll();
      res.json(data);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Prompt 配置 ──

  router.get("/prompts", async (_req, res) => {
    try {
      res.json(await getPrompts());
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  router.put("/prompts", async (req, res) => {
    try {
      await savePrompts(req.body);
      refreshAll();
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── 系统设置 ──

  router.get("/settings", async (_req, res) => {
    try {
      // 返回设置但脱敏 API Key
      const settings = await getSettings();
      const safe = JSON.parse(JSON.stringify(settings));
      if (safe.llm?.apiKey) {
        safe.llm.apiKey = safe.llm.apiKey.slice(0, 4) + "****" + safe.llm.apiKey.slice(-4);
      }
      res.json(safe);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  router.put("/settings", async (req, res) => {
    try {
      const current = await getSettings();
      const merged = {
        llm: { ...current.llm, ...(req.body.llm || {}) },
        data: { ...current.data, ...(req.body.data || {}) },
        logs: { ...current.logs, ...(req.body.logs || {}) },
      };
      await saveSettings(merged);
      refreshAll();
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── 执行日志 ──

  router.get("/logs", async (req, res) => {
    try {
      const logsDir = join(DATA_DIR, "logs");
      await mkdir(logsDir, { recursive: true });

      const files = (await readdir(logsDir))
        .filter((f) => f.endsWith(".jsonl"))
        .sort()
        .reverse();

      const limit = parseInt(req.query.limit) || 50;
      const entries = [];

      for (const file of files) {
        if (entries.length >= limit) break;
        const content = await readFile(join(logsDir, file), "utf-8");
        const lines = content.trim().split("\n").filter(Boolean).reverse();
        for (const line of lines) {
          if (entries.length >= limit) break;
          try { entries.push(JSON.parse(line)); } catch {}
        }
      }

      res.json({ entries });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  router.delete("/logs", async (_req, res) => {
    try {
      const logsDir = join(DATA_DIR, "logs");
      const files = (await readdir(logsDir)).filter((f) => f.endsWith(".jsonl"));
      for (const file of files) {
        await unlink(join(logsDir, file));
      }
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  return router;
}

// ── 辅助 ──

function normalizeTool(tool) {
  return {
    name: tool.name || "",
    displayName: tool.displayName || tool.name || "",
    description: tool.description || "",
    type: tool.type || "mock",
    mockHandler: tool.mockHandler || "",
    inputSchema: tool.inputSchema || { type: "object", properties: {}, required: [] },
    http: tool.http || null,
  };
}

/**
 * 追加一条执行日志
 */
export async function appendLog(entry) {
  try {
    const logsDir = join(DATA_DIR, "logs");
    await mkdir(logsDir, { recursive: true });

    const date = new Date().toISOString().slice(0, 10);
    const filepath = join(logsDir, `${date}.jsonl`);

    await writeFile(filepath, JSON.stringify(entry) + "\n", { flag: "a" });
  } catch {} // 日志写入失败不影响主流程
}
