# SQL Chatbox（LLM + MySQL 报表问答）

一个轻量的 Web 端「对话式数据分析」应用：用户用自然语言提问，LLM 生成**只读 SQL（SELECT / WITH ... SELECT）**并在 MySQL 中查询，结果以**表格 + 图表**形式展示，同时给出中文要点总结。

> 本仓库不包含业务数据库 dump（`Db_project-luotai_*.sql`）以避免超大文件与数据泄露风险；请按下文自行准备并导入。

---

## 亮点特性

- **只读安全**：后端强制校验 SQL，只允许 `SELECT` / `WITH ... SELECT`，并默认 `LIMIT 200`
- **结果面板**：回答（Markdown）+ 图表（Chart.js）+ 表格（搜索/分页/导出 CSV）+ SQL（复制）
- **Schema 浏览**：按库/表查看字段与注释，支持搜索
- **SQL Runner**：支持手动运行只读 SQL，便于验证与二次分析
- **可审阅 UI**：内置 Playwright 冒烟脚本，一键生成截图与检查报告

---

## 截图

桌面端总览：
![桌面端总览](docs/assets/ui-desktop.png)

对话后（SQL + 表格 + 图表）：
![对话后](docs/assets/ui-after-chat.png)

Schema 浏览：
![Schema](docs/assets/ui-schema.png)

SQL Runner：
![SQL Runner](docs/assets/ui-sql-runner.png)

移动端：
![移动端](docs/assets/ui-mobile.png)

---

## 架构与数据流

```mermaid
flowchart LR
  U[用户] -->|自然语言问题| FE[前端 Web UI]
  FE -->|POST /api/chat| BE[Node.js + Express]
  BE -->|读取 Schema/表注释| DB[(MySQL)]
  BE -->|LLM 生成只读 SQL| LLM[OpenAI Compatible API]
  BE -->|执行只读 SQL| DB
  BE -->|rows/columns + chart spec| FE
  FE -->|表格/图表渲染| U
```

---

## 快速开始

### 1) 环境要求

- Node.js **18+**
- MySQL 可连接（默认 `127.0.0.1:3306`）

### 2) 安装依赖

```bash
npm install
```

### 3) 配置 `.env`

```bash
cp .env.example .env
```

编辑 `.env`（至少需要 LLM 配置）：

- `OPENAI_API_BASE`
- `OPENAI_API_KEY`
- `CHAT_MODEL`

数据库配置（可选，未填使用默认值）：

- `MYSQL_HOST`（默认 `127.0.0.1`）
- `MYSQL_PORT`（默认 `3306`）
- `MYSQL_USER`（默认 `root`）
- `MYSQL_PASSWORD`（默认空）
- `MYSQL_DATABASE`（默认 `project-luotai`）

### 4) 初始化数据库（导入你的 dump）

将你的 dump（例如 `Db_project-luotai_20260112_023209.sql`）放到仓库根目录，或直接传入路径：

```bash
bash scripts/init_db.sh
# 或
bash scripts/init_db.sh /path/to/your.dump.sql
```

### 5) 启动应用

```bash
npm run dev
```

打开：`http://localhost:3000`

> 不建议直接用 `file://` 打开 `public/index.html`；如果你把前端部署在别的域名/端口，可以在 URL 上追加：`?api=http://localhost:3000`

---

## 使用指南（建议提问方式）

- “请查询 `a_fin_yf` 表前 5 行”
- “按业务员统计本月应收/回款/差额（表格 + 图表）”
- “找出近 30 天回款金额 Top10 客户，并展示折线趋势”

提示：

- 默认结果最多展示 200 行（避免一次返回过多数据）
- 如果模型生成 SQL 出错，后端会尝试自动修复一次（以提高可用性）

---

## UI 审阅（截图 + 冒烟）

运行 Playwright 脚本会自动启动服务、打开页面、跑关键交互，并输出截图与 `report.json`：

```bash
npm run ui:audit
```

产物目录：`artifacts/ui-audit/<时间戳>/`

---

## 安全与限制

- 仅允许只读查询：`SELECT` / `WITH ... SELECT`
- 会自动补 `LIMIT 200`（除非你明确需要“全部”，也建议加过滤条件）
- 请不要把 `.env` 提交到仓库（本项目已在 `.gitignore` 排除）

---

## 目录结构

- `server/`：Express 后端（`/api/chat`、`/api/sql`、schema API、安全校验等）
- `public/`：纯前端静态页面（聊天、表格、图表、Schema、SQL Runner）
- `scripts/`：数据库初始化脚本与 UI 审阅脚本
- `docs/assets/`：README 插图
