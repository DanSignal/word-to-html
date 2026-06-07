/**
 * 微信消息网关 — WebSocket 连接管理
 * 鉴权、心跳、ACK、下行推送
 */
import { WebSocketServer } from "ws";
import { updateReplyStatus, upsertStats } from "./store.js";

const connections = new Map();
const HEARTBEAT_MS = 60_000;

export function initWebSocket(server, token) {
  const wss = new WebSocketServer({ server, path: "/ws/gateway" });

  wss.on("connection", (ws, req) => {
    const authHeader = req.headers["authorization"] || "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (bearer !== token) {
      ws.close(4001, "Unauthorized");
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host}`);
    const gatewayId = url.searchParams.get("gateway_id");
    if (!gatewayId) {
      ws.close(4002, "Missing gateway_id");
      return;
    }

    console.log(`🔗 网关连接: ${gatewayId} (当前在线: ${connections.size + 1})`);

    const old = connections.get(gatewayId);
    if (old) {
      old.ws.close(4003, "Replaced by new connection");
    }

    let lastPing = Date.now();
    connections.set(gatewayId, { ws, lastPing });

    const heartbeatTimer = setInterval(() => {
      const entry = connections.get(gatewayId);
      if (!entry) { clearInterval(heartbeatTimer); return; }
      if (Date.now() - entry.lastPing > HEARTBEAT_MS) {
        console.log(`⏰ 网关心跳超时: ${gatewayId}`);
        entry.ws.close(4004, "Heartbeat timeout");
        connections.delete(gatewayId);
        clearInterval(heartbeatTimer);
      }
    }, 10_000);

    ws.on("message", (raw) => {
      try {
        const data = JSON.parse(raw.toString());
        const entry = connections.get(gatewayId);
        if (!entry) return;

        switch (data.type) {
          case "ping":
            entry.lastPing = Date.now();
            safeSend(ws, { type: "pong" });
            break;

          case "ack":
            if (data.reply_id && data.status) {
              const note = data.status === "failed"
                ? `网关 ${gatewayId} 微信发送失败（可能：微信未运行/群名不匹配/限流）`
                : "";
              updateReplyStatus(data.reply_id, data.status, note);
              const icon = data.status === "sent" ? "✅" : "❌";
              console.log(`${icon} ACK: ${data.reply_id} → ${data.status} ${note ? "| " + note : ""}`);
            }
            break;

          case "send_report":
            if (data.stats) {
              upsertStats(gatewayId, data.stats);
              console.log(`📊 统计: ${gatewayId} | 总${data.stats.today_total} 成${data.stats.today_success} 败${data.stats.today_failed} 队列${data.stats.queue_depth}`);
            }
            break;

          default:
            // 忽略未知类型
        }
      } catch { /* 非JSON消息忽略 */ }
    });

    ws.on("close", () => {
      console.log(`🔌 网关断开: ${gatewayId} (剩余在线: ${connections.size - 1})`);
      connections.delete(gatewayId);
      clearInterval(heartbeatTimer);
    });

    ws.on("error", () => {
      connections.delete(gatewayId);
      clearInterval(heartbeatTimer);
    });
  });

  console.log("🔌 WebSocket 网关已就绪: /ws/gateway");
}

// ── 下行推送 ──

/**
 * 向指定 gateway 推送回复，失败时自动标记 push_failed
 * @returns {boolean} 推送成功
 */
export function pushReply(gatewayId, reply) {
  const entry = connections.get(gatewayId);

  if (!entry || entry.ws.readyState !== 1) {
    const reason = !entry ? "网关未连接" : "连接已断开";
    console.log(`⚠️ 推送失败 [${reply.reply_id}]: ${reason} (gateway=${gatewayId})`);
    updateReplyStatus(reply.reply_id, "push_failed", reason);
    return false;
  }

  const payload = {
    reply_id: reply.reply_id,
    group_name: reply.group_name,
    content: reply.content,
    priority: reply.priority,
    ref_message_id: reply.message_id,
  };

  const ok = safeSend(entry.ws, payload);
  if (ok) {
    updateReplyStatus(reply.reply_id, "pushed", "已推送至网关，等待微信发送");
    console.log(`📤 已推送: ${reply.reply_id} → ${gatewayId} [${reply.priority}]`);
  } else {
    updateReplyStatus(reply.reply_id, "push_failed", "WebSocket send 失败");
    console.log(`⚠️ 推送失败 [${reply.reply_id}]: WS send 异常`);
  }
  return ok;
}

export function isConnected(gatewayId) {
  const entry = connections.get(gatewayId);
  return entry && entry.ws.readyState === 1;
}

export function getConnectedGateways() {
  return [...connections.keys()];
}

function safeSend(ws, data) {
  try {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(data));
      return true;
    }
  } catch {}
  return false;
}
