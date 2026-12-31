# zhixing-os skill（开源通用版）

给 AI agent 用的知行OS 查询 skill：用户说收件箱、任务、日记、笔记、习惯、目标、书架时，agent 先查 Notion 数据库再回答，不拿本地记忆冒充。

## 前置条件

- 已复制知行OS Notion 模板（中文版或英文版 Life OS）
- 已接入 Better Notion MCP：`@faize555/better-notion-mcp`（npm），并把模板页面分享给你的 Notion integration
- 你的 agent 框架支持 skill 文件（如 Muse / Codex 类的 SKILL.md 约定）

## 用法

1. 把 `SKILL.md` 放进你的 skills 目录。
2. 首次使用：按 SKILL.md 里「数据库注册表」的说明，用 MCP `workspace search` 按库名搜出你自己各库的 `database_id`，填进占位符。
3. 之后直接问 agent「收件箱里有什么」「我进行中的任务」即可。

## 原则

- 只读优先：查询直接做，写入必须用户明确点头
- 日记正文、人物志积分只读不外抄
- 字段含义以模板自带速查文档为准，拿不准标未核实，不猜

## 说明

本 skill 是知行OS 模板作者自用版的脱敏通用化版本：移除了作者个人的数据库 id、工作区信息与使用数据，保留查询方法论与已知坑。模板结构若有更新，注册表字段以你库里实际 schema 为准。
