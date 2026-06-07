/**
 * 图状态定义 — 贯穿所有节点的共享状态
 */
import { Annotation } from "@langchain/langgraph";
import { BaseMessage } from "@langchain/core/messages";

/**
 * @typedef {Object} AgentState
 * @property {BaseMessage[]} messages  - 多轮对话历史
 * @property {string} userInput        - 原始用户输入
 * @property {string} analysis         - 问题分析 / 补全结果
 * @property {boolean} needsClarify    - 是否需要追问用户
 * @property {string} clarifyQuestion  - 追问内容
 * @property {TaskDef[]} subTasks      - 拆解后的子任务列表（含依赖）
 * @property {Object<string, string>} taskResults - {taskId: result}
 * @property {string} finalOutput      - 最终聚合输出
 */

/**
 * @typedef {Object} TaskDef
 * @property {string} id          - 任务 ID
 * @property {string} description - 任务描述
 * @property {string} toolName    - 调用的工具名
 * @property {Object} args        - 工具参数，值可为 "$prevTaskId.field" 引用上游结果
 * @property {string[]} deps      - 依赖的前置任务 ID 列表
 */

export const AgentState = Annotation.Root({
  messages: Annotation({
    reducer: (curr, upd) => [...(curr || []), ...(upd || [])],
    default: () => [],
  }),
  userInput: Annotation({ default: () => "" }),
  analysis: Annotation({ default: () => "" }),
  needsClarify: Annotation({ default: () => false }),
  clarifyQuestion: Annotation({ default: () => "" }),
  subTasks: Annotation({ default: () => [] }),
  taskResults: Annotation({ default: () => ({}) }),
  finalOutput: Annotation({ default: () => "" }),
});
