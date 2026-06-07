/**
 * 微信消息网关 — 内存存储（消息 / 回复 / 统计）
 * 回复状态机: pending → pushed → sent|failed
 *             pending → push_failed (WS不在线)
 */
import { randomUUID } from "node:crypto";

const MAX_HISTORY = 200;

const messages = new Map();
const replies = new Map();
const stats = new Map();

// ── 消息 ──

export function saveMessage(msg) {
  if (messages.has(msg.message_id)) return null;
  const record = { ...msg, created_at: new Date().toISOString() };
  messages.set(msg.message_id, record);
  pruneByGateway(msg.gateway_id);
  return record;
}

export function getMessage(messageId) {
  return messages.get(messageId) || null;
}

export function getRecentHistory(groupName, limit = 5) {
  return [...messages.values()]
    .filter((m) => m.group_name === groupName)
    .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp))
    .slice(-limit);
}

function pruneByGateway(gatewayId) {
  const mine = [...messages.values()]
    .filter((m) => m.gateway_id === gatewayId)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  while (mine.length > MAX_HISTORY) messages.delete(mine.shift().message_id);
}

// ── 回复（含状态机）──

export function saveReply(reply) {
  const record = {
    reply_id: reply.reply_id || `rpl-${randomUUID().slice(0, 8)}`,
    message_id: reply.message_id || "",
    group_name: reply.group_name || "",
    content: reply.content || "",
    priority: reply.priority || "normal",
    status: "pending",
    status_note: "",
    created_at: new Date().toISOString(),
    status_history: [{ status: "pending", time: new Date().toISOString() }],
  };
  replies.set(record.reply_id, record);
  return record;
}

export function getReply(replyId) {
  return replies.get(replyId) || null;
}

export function updateReplyStatus(replyId, status, note = "") {
  const r = replies.get(replyId);
  if (!r) return null;
  r.status = status;
  r.status_note = note;
  r.updated_at = new Date().toISOString();
  r.status_history.push({ status, time: r.updated_at, note });
  return r;
}

// ── 统计 ──

export function upsertStats(gatewayId, data) {
  const existing = stats.get(gatewayId) || {
    gateway_id: gatewayId, today_total: 0, today_success: 0, today_failed: 0, queue_depth: 0,
  };
  const updated = { ...existing, ...data, updated_at: new Date().toISOString() };
  stats.set(gatewayId, updated);
  return updated;
}

export function getStats(gatewayId) {
  return stats.get(gatewayId) || null;
}

export function getAllMessages() {
  return [...messages.values()];
}

export function getAllReplies() {
  return [...replies.values()];
}
