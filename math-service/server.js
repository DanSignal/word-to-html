const express = require("express");

const app = express();
app.use(express.json());

// 请求日志中间件
app.use((req, res, next) => {
  const start = Date.now();
  const { method, url } = req;

  res.on("finish", () => {
    const duration = Date.now() - start;
    const timestamp = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    console.log(`[${timestamp}] ${method} ${url} → ${res.statusCode} (${duration}ms)`);
  });

  next();
});

const PORT = process.env.PORT || 3456;

// 健康检查
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "math-service", version: "1.1.0" });
});

// 加法
app.post("/api/add", (req, res) => {
  const { a, b } = req.body;

  if (typeof a !== "number" || typeof b !== "number") {
    return res.status(400).json({
      error: "参数 a 和 b 必须是数字",
    });
  }

  const result = a + b;
  res.json({ operation: "add", a, b, result });
});

// 减法
app.post("/api/subtract", (req, res) => {
  const { a, b } = req.body;

  if (typeof a !== "number" || typeof b !== "number") {
    return res.status(400).json({
      error: "参数 a 和 b 必须是数字",
    });
  }

  const result = a - b;
  res.json({ operation: "subtract", a, b, result });
});

// 随机句子池
const randomSentences = [
  "代码写得好，bug 自然少 🐛",
  "今天的努力，是明天的基石 🧱",
  "数学是宇宙的语言 ✨",
  "每一个 Bug 都是成长的阶梯 🪜",
  "保持好奇心，世界会给你惊喜 🎁",
  "思考是最高级的运算 🧠",
  "简单即美，大道至简 ☯️",
  "0 和 1 构建了整个世界 🌍",
  "千里之行，始于足下 🏃",
  "没有完美的代码，只有不断迭代的追求 🔄",
];

// 用户反馈接口
app.get("/api/feedback", (req, res) => {
  const { userId } = req.query;

  if (!userId || typeof userId !== "string" || !userId.trim()) {
    return res.status(400).json({
      error: "参数 userId 必须是非空字符串",
    });
  }

  const now = new Date();
  const timestamp = now.toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
  const sentence = randomSentences[Math.floor(Math.random() * randomSentences.length)];

  res.json({
    userId: userId.trim(),
    timestamp,
    message: sentence,
  });
});

app.listen(PORT, () => {
  console.log(`🧮 math-service REST API 已启动 → http://localhost:${PORT}`);
  console.log(`   POST /api/add        加法`);
  console.log(`   POST /api/subtract    减法`);
  console.log(`   GET  /api/health      健康检查`);
  console.log(`   GET  /api/feedback    用户反馈`);
});
