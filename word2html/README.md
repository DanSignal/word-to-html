# Word 转 HTML 预览工具

将 `.docx` 文件转换为 HTML 页面，保留段落样式、加粗、下划线、表格和自动编号，适用于合同/协议类文档的在线预览。

## 环境要求

- Node.js >= 18
- npm >= 9

## 启动方式

```bash
npm install
npm start
```

访问 `http://localhost:5000`，上传 `.docx` 文件即可预览转换结果。

## 项目结构

```
├── server.js           # Express 服务，multer 处理文件上传
├── converter.js        # 核心转换逻辑（XML 解析 → HTML 输出）
├── demo.css            # 输出 HTML 的内嵌样式基准
├── demo.html           # 预期输出参考
├── package.json
└── templates/
    └── index.html      # 前端上传与预览页面
```

## 运行原理

1. 前端上传 `.docx` 文件至 Express 服务
2. `converter.js` 使用 `adm-zip` 解压 docx（本质是 ZIP），读取其中的 XML 文件：
   - `word/document.xml` — 文档正文
   - `word/styles.xml` — 段落和字符样式定义
   - `word/numbering.xml` — 自动编号规则
   - `word/_rels/document.xml.rels` — 图片关系映射
3. 基于 `@xmldom/xmldom` 逐段落解析 XML，提取文本、格式（加粗/下划线/对齐/缩进）、编号、表格结构、图片
4. 组装为带内嵌 CSS 的 HTML 片段返回前端，通过 iframe 预览

## 注意事项

- 仅支持 `.docx` 格式（Word 2007+），不支持 `.doc`
- 输出 HTML 依赖 `demo.css` 中的样式约定，修改样式需同步更新该文件
- 字符样式继承只做一级查找，多级继承链可能解析不完整
- 编号计数器按 `(numId, ilvl)` 分组递增，部分场景可能遗漏重置

## 可能存在的问题

- **内容遗漏**：SDT 表单域、超链接包裹的段落、页眉页脚、脚注、文本框等内容不会被转换
- **格式偏差**：字体、字号、颜色、行间距等视觉属性不保留，统一使用 `demo.css` 中的默认样式
- **表格局限**：垂直合并单元格依赖近似算法，复杂嵌套表格可能结构错乱
- **图片支持**：仅提取 `w:drawing` 引用的图片，OLE 对象、图表等不支持
- **编号异常**：同一 `numId` 在文档中多次重启编号时，计数器可能不重置

**建议转换后对照原文逐段核对，正式合同请以 Word 文件为准。**
