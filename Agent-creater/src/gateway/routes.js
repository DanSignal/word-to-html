/**
 * 微信消息网关 — HTTP 路由
 * POST /api/messages — 接收上行消息
 */
import { Router } from "express";
import { saveMessage, saveReply, getRecentHistory, getAllMessages, getAllReplies } from "./store.js";
import { generateReply } from "./mockAI.js";
import { pushReply } from "./wsHandler.js";

/**
 * 创建网关路由
 * @param {string} token - 鉴权 token
 */
export function createGatewayRouter(token) {
  const router = Router();

  // ── 鉴权中间件 ──
  router.use((req, res, next) => {
    const auth = req.headers["authorization"] || "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (bearer !== token) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    next();
  });

  // ── POST /api/messages ──
  router.post("/messages", async (req, res) => {
    try {
      const {
        gateway_id,
        message_id,
        group_name,
        sender_name,
        sender_remark,
        content,
        timestamp,
      } = req.body;

      // 校验必填字段
      if (!gateway_id || !message_id || !content) {
        return res.status(400).json({ error: "gateway_id, message_id, content 为必填字段" });
      }

      // 1. 存储消息（去重）
      const msg = saveMessage({
        gateway_id,
        message_id,
        group_name: group_name || "",
        sender_name: sender_name || "",
        sender_remark: sender_remark || sender_name || "",
        content,
        timestamp: timestamp || new Date().toISOString(),
      });

      if (!msg) {
        // 重复消息，直接返回 ok
        return res.json({ status: "ok", dedup: true });
      }

      const nameTag = sender_remark || sender_name || "?";
      console.log(`📩 [${group_name}] ${nameTag}: ${content.slice(0, 60)}`);

      // 2. 获取上下文历史
      const history = getRecentHistory(group_name, 5);

      // 3. AI 生成回复
      const aiReply = await generateReply({
        group_name: group_name || "",
        sender_remark: nameTag,
        content,
        history,
      });

      // 4. 存储回复 (status=pending)
      const reply = saveReply({
        message_id,
        group_name: group_name || "",
        content: aiReply.content,
        priority: aiReply.priority,
      });

      console.log(`🤖 [${aiReply.priority}] ${reply.reply_id}: ${aiReply.content.slice(0, 60)}`);

      // 5. WS 推送（内部自动更新 reply 状态: pushed / push_failed）
      const pushed = pushReply(gateway_id, reply);

      res.json({
        status: "ok",
        reply_id: reply.reply_id,
        pushed,
        push_detail: pushed ? "已推送至网关" : "网关不在线，等待WS连接后由网关拉取",
      });
    } catch (e) {
      console.error("消息处理失败:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // ── GET /api/messages（调试：查看所有消息和回复）──
  router.get("/messages", (_req, res) => {
    res.json({
      messages: getAllMessages(),
      replies: getAllReplies(),
    });
  });

  return router;
}
