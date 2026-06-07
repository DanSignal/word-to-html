# math-service API 文档

基础数学运算 REST API 服务。

> 当前版本：**1.1.0**

## 地址

```
http://localhost:3456
```

## 接口列表

### 1. 健康检查

**GET** `/api/health`

返回服务运行状态。

**响应示例：**

```json
{
  "status": "ok",
  "service": "math-service",
  "version": "1.1.0"
}
```

---

### 2. 加法

**POST** `/api/add`

计算两数之和。

**请求体：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| a    | number | 是 | 第一个加数 |
| b    | number | 是 | 第二个加数 |

**请求示例：**

```bash
curl -X POST http://localhost:3456/api/add \
  -H "Content-Type: application/json" \
  -d '{"a": 3, "b": 5}'
```

**响应示例：**

```json
{
  "operation": "add",
  "a": 3,
  "b": 5,
  "result": 8
}
```

**错误响应 (400)：**

```json
{
  "error": "参数 a 和 b 必须是数字"
}
```

---

### 3. 减法

**POST** `/api/subtract`

计算两数之差 (a - b)。

**请求体：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| a    | number | 是 | 被减数 |
| b    | number | 是 | 减数 |

**请求示例：**

```bash
curl -X POST http://localhost:3456/api/subtract \
  -H "Content-Type: application/json" \
  -d '{"a": 10, "b": 4}'
```

**响应示例：**

```json
{
  "operation": "subtract",
  "a": 10,
  "b": 4,
  "result": 6
}
```

---

### 4. 用户反馈

**GET** `/api/feedback`

传入用户 ID，返回用户ID、当前时间和一句随机格言。

**查询参数：**

| 字段   | 类型   | 必填 | 说明   |
|--------|--------|------|--------|
| userId | string | 是   | 用户ID |

**请求示例：**

```bash
curl "http://localhost:3456/api/feedback?userId=zhangsan"
```

**响应示例：**

```json
{
  "userId": "zhangsan",
  "timestamp": "2026/5/30 14:30:00",
  "message": "代码写得好，bug 自然少 🐛"
}
```

**错误响应 (400)：**

```json
{
  "error": "参数 userId 必须是非空字符串"
}
```

---

## MCP 配置

### 1. 项目 `.mcp.json`（已配置）

```json
{
  "mcpServers": {
    "math-service": {
      "command": "node",
      "args": ["/Users/caodanyang/ai-code/math-service/mcp-bridge.js"],
      "env": {
        "MATH_API_URL": "http://localhost:3456"
      }
    }
  }
}
```

### 2. `settings.local.json` 批准（已配置）

```json
{
  "enabledMcpjsonServers": ["math-service"]
}
```

### 3. 启动步骤

```bash
# 终端1：启动 REST API 服务
cd math-service && npm start

# 终端2：重启 Claude Code 会话，MCP 工具自动加载
```

> **注意**：REST API 必须先启动，MCP bridge 才能正常调用。
