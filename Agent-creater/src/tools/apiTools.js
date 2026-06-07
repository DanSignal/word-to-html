/**
 * API 工具集 — 从 data/tools.json 动态加载工具注册表
 * 支持 mock 和 http 两种类型，工具描述自动按 MCP Schema 格式化
 */
import { getTools } from "../data/loader.js";
import { executeMockHandler } from "./mockHandlers.js";

// ── 运行时缓存 ──
let _toolsCache = null;      // 工具列表内存缓存
let _toolsDescCache = null;  // LLM 可用的工具描述文本

/**
 * 重新加载工具列表（热加载入口）
 */
export async function reloadTools() {
  _toolsCache = null;
  _toolsDescCache = null;
}

/**
 * 获取全部工具定义
 */
export async function getAllTools() {
  if (!_toolsCache) {
    _toolsCache = await getTools();
  }
  return _toolsCache;
}

/**
 * 生成 LLM 友好的工具列表描述（MCP Schema 格式）
 */
export async function getToolsDescription() {
  if (_toolsDescCache) return _toolsDescCache;

  const tools = await getAllTools();

  const parts = tools.map((t) => {
    const params = t.inputSchema?.properties
      ? Object.entries(t.inputSchema.properties)
          .map(([name, def]) => {
            const req = t.inputSchema.required?.includes(name) ? " (必填)" : "";
            return `      ${name}: ${def.type} — ${def.description}${req}`;
          })
          .join("\n")
      : "      无参数";

    return `### ${t.name}\n描述: ${t.description}\n参数:\n${params}`;
  });

  _toolsDescCache = parts.join("\n\n");
  return _toolsDescCache;
}

/**
 * 执行指定工具（从工具注册表查找并执行）
 * @param {string} toolName
 * @param {Object} args
 * @returns {Promise<string>}
 */
export async function executeTool(toolName, args) {
  const tools = await getAllTools();
  const tool = tools.find((t) => t.name === toolName);

  if (!tool) {
    return `[错误] 未注册的工具: ${toolName}`;
  }

  if (tool.type === "mock") {
    return executeMockHandler(tool.mockHandler, args);
  }

  if (tool.type === "http") {
    return executeHttpTool(tool, args);
  }

  return `[错误] 不支持的工具类型: ${tool.type}`;
}

/**
 * 执行 HTTP 类型工具（调用远程服务）
 */
async function executeHttpTool(tool, args) {
  const http = tool.http;
  if (!http || !http.baseUrl) {
    return `[错误] 工具 ${tool.name} 的 HTTP 配置不完整`;
  }

  let url = (http.baseUrl + (http.path || "")).replace(/\/$/, "");
  let body = null;

  // 拼接固定参数
  const mergedArgs = { ...(http.fixedParams || {}), ...args };

  try {
    const fetchOptions = {
      method: http.method || "POST",
      headers: { "Content-Type": "application/json", ...(http.headers || {}) },
      signal: AbortSignal.timeout(http.timeout || 10000),
    };

    if (http.bodyMapping === "query" || http.method === "GET") {
      const qs = new URLSearchParams(mergedArgs).toString();
      url += (url.includes("?") ? "&" : "?") + qs;
    } else if (http.bodyMapping === "urlPath") {
      for (const [key, val] of Object.entries(mergedArgs)) {
        url = url.replace(`{{${key}}}`, encodeURIComponent(val));
      }
    } else {
      fetchOptions.body = JSON.stringify(mergedArgs);
    }

    const response = await fetch(url, fetchOptions);

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      return `[HTTP ${response.status}] ${errText || response.statusText}`;
    }

    const data = await response.json();
    return JSON.stringify(extractJSONPath(data, http.resultPath));
  } catch (e) {
    return `[请求失败] ${e.message}`;
  }
}

/**
 * 简单的 JSONPath 提取（仅支持 $.field.subfield 形式）
 */
function extractJSONPath(obj, path) {
  if (!path || path === "$") return obj;
  const keys = path.replace(/^\$\./, "").split(".");
  let cur = obj;
  for (const k of keys) {
    if (cur == null) return null;
    cur = cur[k];
  }
  return cur;
}
