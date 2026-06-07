/**
 * 图节点实现 — 数据驱动版本
 * 流程：分析意图 → 拆解（含依赖）→ DAG 分层并行执行 → 聚合输出
 */
import { HumanMessage, SystemMessage, AIMessage } from "@langchain/core/messages";
import { getLLM } from "../config.js";
import { getToolsDescription, executeTool } from "../tools/apiTools.js";
import { getCapabilities, getPrompts } from "../data/loader.js";

// ── 引用解析 ──

function resolveArgs(args, taskResults) {
  const resolved = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== "string") {
      resolved[key] = value;
      continue;
    }
    resolved[key] = value.replace(/\$(\d+)\.(\w+)/g, (_, taskId, field) => {
      const raw = taskResults[taskId];
      if (!raw) return `[未找到任务${taskId}结果]`;
      try {
        const parsed = JSON.parse(raw);
        return parsed[field] ?? raw;
      } catch {
        return raw;
      }
    });
  }
  return resolved;
}

// ── Prompt 构建 ──

async function buildAnalyzePrompt() {
  const toolsDesc = await getToolsDescription();
  const caps = await getCapabilities();
  const prompts = await getPrompts();

  const capabilities = [
    "## 支持\n" + caps.supported.map((s) => `- ${s}`).join("\n"),
    "## 不支持\n" + caps.unsupported.map((s) => `- ${s}`).join("\n"),
  ].join("\n");

  return prompts.analyzeIntent.system
    .replace("{{capabilities}}", capabilities)
    .replace("{{tools}}", toolsDesc);
}

async function buildDecomposePrompt(analysis) {
  const toolsDesc = await getToolsDescription();
  const caps = await getCapabilities();
  const prompts = await getPrompts();

  return prompts.decomposeWithDeps.system
    .replace("{{tools}}", toolsDesc)
    .replace("{{analysis}}", analysis)
    .replace("{{constraints}}", JSON.stringify(caps.constraints, null, 2))
    .replace("{{maxDAGDepth}}", String(caps.constraints.maxDAGDepth || 5));
}

async function buildAggregatePrompt(userInput, analysis, resultsStr) {
  const prompts = await getPrompts();
  return prompts.aggregateAndOutput.system
    .replace("{{userInput}}", userInput)
    .replace("{{analysis}}", analysis)
    .replace("{{results}}", resultsStr);
}

// ── DAG 执行器 ──

/**
 * @param {Array} subTasks
 * @param {Function} [onProgress] - ({ type, level?, taskId?, result?, taskIds? }) => void
 * @returns {Promise<Object<string,string>>}
 */
async function executeDAG(subTasks, onProgress) {
  const taskResults = {};
  const completed = new Set();
  let levelIdx = 0;

  while (completed.size < subTasks.length) {
    const ready = subTasks.filter((t) => {
      if (completed.has(t.id)) return false;
      return t.deps.every((depId) => completed.has(depId));
    });

    if (ready.length === 0) {
      const remaining = subTasks.filter((t) => !completed.has(t.id));
      for (const t of remaining) {
        const missing = t.deps.filter((d) => !completed.has(d));
        taskResults[t.id] = `[跳过] 依赖未就绪: ${missing.join(", ")}`;
        completed.add(t.id);
      }
      break;
    }

    if (onProgress) {
      onProgress({ type: "level_start", level: levelIdx, taskIds: ready.map((t) => t.id) });
    }

    const levelResults = await Promise.all(
      ready.map(async (task) => {
        if (onProgress) onProgress({ type: "task_start", taskId: task.id });
        const resolvedArgs = resolveArgs(task.args, taskResults);
        const result = await executeTool(task.toolName, resolvedArgs);
        if (onProgress) onProgress({ type: "task_done", taskId: task.id, result });
        return { id: task.id, result };
      })
    );

    for (const { id, result } of levelResults) {
      taskResults[id] = result;
      completed.add(id);
    }
    levelIdx++;
  }

  return taskResults;
}

// ── 节点函数 ──

export async function analyzeIntent(state) {
  const llm = getLLM();
  const systemPrompt = await buildAnalyzePrompt();

  const response = await llm.invoke([
    new SystemMessage(systemPrompt),
    new HumanMessage(state.userInput),
  ]);

  let result;
  try {
    result = JSON.parse(response.content.trim());
  } catch {
    result = { needsClarify: false, clarifyQuestion: "", analysis: response.content };
  }

  return {
    analysis: result.analysis || "",
    needsClarify: result.needsClarify || false,
    clarifyQuestion: result.clarifyQuestion || "",
    messages: [new AIMessage(result.analysis || response.content)],
  };
}

export async function decomposeWithDeps(state) {
  const llm = getLLM();
  const systemPrompt = await buildDecomposePrompt(state.analysis);

  const response = await llm.invoke([new SystemMessage(systemPrompt)]);

  let subTasks = [];
  try {
    subTasks = JSON.parse(response.content.trim());
  } catch {
    subTasks = [];
  }

  return { subTasks };
}

export async function executeDAGNode(state) {
  const subTasks = state.subTasks;
  if (!subTasks || subTasks.length === 0) {
    return { taskResults: {} };
  }
  const taskResults = await executeDAG(subTasks);
  return { taskResults };
}

export async function aggregateAndOutput(state) {
  const llm = getLLM();

  const resultsStr = Object.entries(state.taskResults)
    .map(([id, result]) => `- 任务${id}: ${result}`)
    .join("\n");

  const systemPrompt = await buildAggregatePrompt(state.userInput, state.analysis, resultsStr);
  const response = await llm.invoke([new SystemMessage(systemPrompt)]);

  return {
    finalOutput: response.content,
    messages: [new AIMessage(response.content)],
  };
}

export { executeDAG };
