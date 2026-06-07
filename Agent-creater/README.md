# Agent-Creater

基于 **LangGraph.js + DeepSeek** 的智能 Agent 框架脚手架。

## 流程

```
用户输入 → 意图分析/补全（多轮对话）→ 拆解子任务（含依赖 DAG）
        → 分层并行执行（链式多级 API 调用）
        → 聚合结果 → 大模型加工输出
```

### DAG 执行示意

```
拆解结果：
┌─────────────┐
│ 任务1: 搜索 │  (deps: [])
└──────┬──────┘
       │ $1.userId
┌──────▼──────┐    ┌─────────────┐
│ 任务2: 查单 │    │ 任务3: 查天气│  ← 层级1 并行执行
└──────┬──────┘    └─────────────┘
       │ $2.orderId
┌──────▼──────┐
│ 任务4: 查物流│  ← 层级2 等待层级1全部完成
└─────────────┘
```

## 快速开始

```bash
cd Agent-creater
npm install
cp .env.example .env      # 编辑 .env 填入 DeepSeek API Key
npm start                 # 启动 → http://localhost:5000
```

打开浏览器访问 `http://localhost:5000` 即可使用 H5 对话界面。

CLI 模式：`npm run cli`

## 项目结构

```
Agent-creater/
├── src/
│   ├── index.js           # 入口（Web 服务 + H5 / CLI）
│   ├── config.js          # LLM 配置（OpenAI 兼容接口）
│   ├── graph/
│   │   ├── state.js       # 共享状态定义
│   │   ├── nodes.js       # 节点实现（分析/拆解/DAG执行/聚合）
│   │   └── builder.js     # 图拓扑构建 + 条件路由
│   └── tools/
│       └── apiTools.js    # 工具注册表 + 模拟 API
├── public/
│   └── index.html         # H5 对话界面 + DAG 可视化
├── package.json
└── .env.example
```

## 拓展指南

- **新增工具**: 在 `apiTools.js` 的 `TOOLS_REGISTRY` 中注册 + 实现 handler
- **链式调用**: LLM 拆解时自动标注 deps + `$taskId.field` 参数引用，执行器自动分层解析
- **自定义节点**: 在 `nodes.js` 中添加函数，在 `builder.js` 中注册到图
- **修改拓扑**: 在 `builder.js` 中调整节点和边的连接
