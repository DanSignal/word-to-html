/**
 * 微信消息网关 — AI 回复生成
 * 加载 customer-service-responder skill 作为系统提示词，
 * 优先使用 DeepSeek LLM，不可用时回退到 skill 话术规则
 */
import { getLLM } from "../config.js";
import { loadSkill } from "../data/loader.js";

let _skillBody = null;

/**
 * 加载 skill 正文（懒加载 + 内存缓存）
 */
async function getSkillBody() {
  if (_skillBody) return _skillBody;
  const skill = await loadSkill("customer-service-responder");
  _skillBody = skill.body;
  return _skillBody;
}

/**
 * 生成 AI 回复
 * @param {object} ctx - { group_name, sender_remark, content, history[] }
 * @returns {Promise<{ content: string, priority: "normal"|"urgent" }>}
 */
export async function generateReply(ctx) {
  const skillBody = await getSkillBody();

  try {
    const llm = getLLM();
    const historyText = (ctx.history || [])
      .map((h) => `[${h.sender_remark || h.sender_name}]: ${h.content}`)
      .join("\n");

    // 系统提示词 = skill 定义
    const systemPrompt = `${skillBody}

---

## 当前上下文
- 群名：${ctx.group_name}
- 发消息客户备注：${ctx.sender_remark}`;

    // 用户消息 = 历史 + 最新消息
    const userMsg = `对话历史：
${historyText || "(无历史)"}

客户最新消息：${ctx.content}

请按你的情绪识别规则和话术模板，生成最终回复。严格只输出话术文本，不加前缀解释。`;

    const resp = await llm.invoke([
      { role: "system", content: systemPrompt },
      { role: "user", content: userMsg },
    ]);

    const text = typeof resp.content === "string" ? resp.content : String(resp.content || "");
    const clean = text.trim();

    // 判断紧急程度（匹配 skill 中的情绪规则）
    const priority = /愤怒|urgent|紧急|立刻|马上|脏话|投诉|曝光/i.test(ctx.content)
      ? "urgent"
      : "normal";

    return { content: clean || fallbackReply(ctx), priority };
  } catch (e) {
    console.error("LLM 调用失败，回退规则匹配:", e.message);
    return mockReply(ctx);
  }
}

// ── 规则匹配回退（基于 skill 话术模板）──

function mockReply(ctx) {
  const msg = ctx.content || "";
  const name = ctx.sender_remark || "";

  // 根据 skill 情绪识别规则匹配
  const angry = /他妈的|垃圾|投诉|曝光|傻逼|操|妈的|骗子|坑|差评/i;
  const anxious = /急|马上|多久|能不能行|会不会丢|怎么办|赶紧|快点/i;
  const disappointed = /算了|行吧|就这样吧|上次|又|第.*次/i;
  const thanks = /谢谢|感谢|解决了|好了|很棒|不错/i;

  if (angry.test(msg)) {
    return {
      content: name
        ? `${name}，非常抱歉给您带来这么不好的体验。您反馈的问题我已经升级为优先处理工单，稍后会有专人直接联系您跟进，预计1小时内给您明确答复。`
        : `非常抱歉给您带来这么不好的体验。您反馈的问题我已经升级为优先处理工单，稍后会有专人直接联系您跟进，预计1小时内给您明确答复。`,
      priority: "urgent",
    };
  }

  if (anxious.test(msg)) {
    return {
      content: `收到，我马上帮您排查，预计5-10分钟内给您结果，请稍等。`,
      priority: "urgent",
    };
  }

  if (disappointed.test(msg)) {
    return {
      content: name
        ? `${name}，感谢您一直以来的支持，这次确实是我们没做好。我已经在排查原因，稍后给您详细说明。`
        : `感谢您一直以来的支持，这次确实是我们没做好。我已经在排查原因，稍后给您详细说明。`,
      priority: "normal",
    };
  }

  if (thanks.test(msg)) {
    return {
      content: `很高兴能帮到您，后续有任何问题随时联系。`,
      priority: "normal",
    };
  }

  // 中性 — 默认走 skill 的中性模板
  return {
    content: `收到，已为您记录，正在处理中，稍后回复您。`,
    priority: "normal",
  };
}

function fallbackReply(ctx) {
  const name = ctx.sender_remark || "";
  return name
    ? `${name}，不好意思，我没太理解您的问题，能再详细描述一下吗？我马上为您处理。`
    : `不好意思，我没太理解您的问题，能再详细描述一下吗？我马上为您处理。`;
}
