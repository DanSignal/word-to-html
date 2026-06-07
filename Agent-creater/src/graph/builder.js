/**
 * 图构建器 — 定义节点拓扑和条件路由
 */
import { StateGraph, END, MemorySaver } from "@langchain/langgraph";
import { AgentState } from "./state.js";
import {
  analyzeIntent,
  decomposeWithDeps,
  executeDAGNode,
  aggregateAndOutput,
} from "./nodes.js";

/**
 * 路由：是否需要追问用户补充信息
 */
function shouldClarify(state) {
  if (state.needsClarify) return "clarify";
  return "decompose";
}

/**
 * 构建并编译图
 */
export function buildGraph() {
  const workflow = new StateGraph(AgentState)
    .addNode("analyze", analyzeIntent)
    .addNode("decompose", decomposeWithDeps)
    .addNode("execute", executeDAGNode)
    .addNode("aggregate", aggregateAndOutput);

  // 边
  workflow.addEdge("__start__", "analyze");

  workflow.addConditionalEdges("analyze", shouldClarify, {
    clarify: END,       // 需要追问 → 暂停等用户补充
    decompose: "decompose",
  });

  workflow.addEdge("decompose", "execute");
  workflow.addEdge("execute", "aggregate");
  workflow.addEdge("aggregate", END);

  // 带记忆（支持多轮对话）
  const checkpointer = new MemorySaver();
  return workflow.compile({ checkpointer });
}
