/**
 * Mock 工具处理器 — 模拟 API 调用的本地实现
 * 每个 handler 名对应 data/tools.json 中的 mockHandler 字段
 */

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── 注册表：name → handler function ──
export const MOCK_HANDLERS = {
  webSearch: async (args) => {
    await sleep(300);
    const query = args.query || "";
    return JSON.stringify({
      results: [{ title: `${query} - 搜索结果1`, url: `https://example.com/${encodeURIComponent(query)}`, snippet: `关于"${query}"的相关信息摘要...` }],
      total: 1,
    });
  },

  fetchPage: async (args) => {
    await sleep(500);
    const url = args.url || "";
    return JSON.stringify({
      url,
      title: "页面标题（模拟）",
      content: `从 ${url} 抓取到的页面正文内容...（模拟数据，实际请配置为 http 类型工具指向真实抓取服务）`,
    });
  },

  weatherQuery: async (args) => {
    await sleep(200);
    const city = args.city || "未知城市";
    return JSON.stringify({
      city,
      temperature: `${20 + Math.floor(Math.random() * 15)}°C`,
      weather: "晴",
      humidity: "45%",
      wind: "北风 3级",
      updateTime: new Date().toISOString(),
    });
  },
};

/**
 * 执行 Mock 工具
 */
export async function executeMockHandler(handlerName, args) {
  const handler = MOCK_HANDLERS[handlerName];
  if (!handler) {
    return `[错误] 未知的 Mock 处理器: ${handlerName}`;
  }
  return handler(args || {});
}
