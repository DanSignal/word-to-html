/**
 * 数据文件加载器 — 带内存缓存 + 热重载
 * 读取 data/*.json，提供 get/put 操作，写入后缓存自动失效
 */
import { readFile, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, "..", "..", "data");

// ── 缓存 ──
const cache = new Map();

/**
 * 读取 JSON 文件（优先走缓存）
 */
async function readJSON(filename) {
  if (cache.has(filename)) return cache.get(filename);
  const filepath = join(DATA_DIR, filename);
  const raw = await readFile(filepath, "utf-8");
  const data = JSON.parse(raw);
  cache.set(filename, data);
  return data;
}

/**
 * 写入 JSON 文件（同步更新缓存 + 确保目录存在）
 */
async function writeJSON(filename, data) {
  const filepath = join(DATA_DIR, filename);
  const { mkdir } = await import("node:fs/promises");
  await mkdir(dirname(filepath), { recursive: true });
  await writeFile(filepath, JSON.stringify(data, null, 2) + "\n", "utf-8");
  cache.set(filename, data); // 更新缓存
}

/**
 * 使缓存失效（写入后自动调用，也支持手动刷新）
 */
function invalidate(filename) {
  cache.delete(filename);
}

/**
 * 读取完整工具注册表
 */
export async function getTools() {
  return (await readJSON("tools.json")).tools;
}

/**
 * 按名称查找单个工具
 */
export async function getTool(name) {
  const tools = await getTools();
  return tools.find((t) => t.name === name) || null;
}

/**
 * 保存全部工具
 */
export async function saveTools(tools) {
  await writeJSON("tools.json", { tools });
}

/**
 * 读取能力声明
 */
export async function getCapabilities() {
  return readJSON("capabilities.json");
}

/**
 * 保存能力声明
 */
export async function saveCapabilities(data) {
  await writeJSON("capabilities.json", data);
}

/**
 * 读取 Prompt 配置
 */
export async function getPrompts() {
  return readJSON("prompts.json");
}

/**
 * 保存 Prompt 配置
 */
export async function savePrompts(data) {
  await writeJSON("prompts.json", data);
}

/**
 * 读取系统设置
 */
export async function getSettings() {
  return readJSON("settings.json");
}

/**
 * 保存系统设置
 */
export async function saveSettings(data) {
  await writeJSON("settings.json", data);
}

/**
 * 刷新全部缓存
 */
export function refreshAll() {
  cache.clear();
}
