/**
 * LLM 配置 — OpenAI 兼容接口接入 DeepSeek
 */
import "dotenv/config";
import { ChatOpenAI } from "@langchain/openai";

let _llm = null;

/**
 * 获取配置好的 ChatOpenAI 实例（单例）
 */
export function getLLM() {
  if (!_llm) {
    _llm = new ChatOpenAI({
      model: process.env.DEEPSEEK_MODEL || "deepseek-chat",
      configuration: {
        baseURL: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
        apiKey: process.env.DEEPSEEK_API_KEY || "",
      },
      temperature: 0.3,
    });
  }
  return _llm;
}
