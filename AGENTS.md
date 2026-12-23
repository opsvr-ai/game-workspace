# AGENTS.md — 蠢驴电竞陪玩派单管理系统

## 客户端更新规则（老板 2026-12-22 定稿，长期有效）

陪玩端以后更新只按这一条规则执行，不再自定「等空闲 / 等这一单结束」等例外：

1. **开机强制静默更新**：陪玩端启动后先检查并静默下载、安装新版，新版落地后才进入正式接单；不需要陪玩点确认，不弹 UAC，不等空闲。
2. **更新过程中点接单 / 娱乐统一提醒**：点「接单」（含空闲待接单、抢单、开始服务、接受邀请等）或「娱乐」时，如果客户端正在更新，只提示 **「正在更新」**，不进入模式、不取消更新。
3. **发版无需再请示**：老板 2026-12-23 明确「以后不要问，直接发」；后续新版客户端直接打包、上传、写版本并验证。
4. 发布新版客户端时按此规则验证：开机检查 → 静默更新 → 更新期间点接单/娱乐提示「正在更新」→ 装好后重新进入工作。
5. 旧规则中与此冲突的描述（例如「推迟到空闲后」「等这一单结束再装」）一律以本规则为准。

## 工作准则（最高优先级，先于一切任务）

这是用户明确要求、必须长期遵守的最基本干活方式：

1. **先验证链路，再动功能。** 动手修任何具体功能前，先确认整条交付链路是通的：
   `代码改动 → 打包 → 服务器部署 → 客户端自动更新 → 落地安装/目录`。
   链路没通，修再多功能都是白搭。
2. **修根，不修叶子。** 用户报多个症状时，先判断是不是同一个根因，一起挖到根、一起改。
   不要用户报一个就单独修一个，导致反复返工。
3. **自己先验证，少让用户重复试。** 能在服务端/后台/脚本里验证的，先自己验证完；
   只把用户真正必须手动点的那一步交给他，并给清晰清单，不要反复让他“再试一次”。
4. **改完必复查整条链路。** 每次交付前，用可验证的证据确认结果（部署成功、版本正确、
   目录正确、自动更新可完成），而不是口头说“应该好了”。
5. **提交、打包、发布、部署都不必先问，直接做；终端程序客户端新版也直接发布（老板 2026-12-23 明确指示：以后不要问，直接发）。**（用户明确要求，2026-09-19；
   2026-10-03 补充确认；2026-12-23 更新）
   **默认流程（不用问，做完自己验证到底）：** 任何改动任务完成后 —— ① `git add` + 提交（Conventional Commits）
   ② `git push origin master`（远端 `opsvr-ai/game-workspace`）③ **服务端/网页端部署**：
   前端 `python scripts\_deploy_web_cloud.py` + `python scripts\_set_web_version.py vXXX`；
   服务端 `python scripts\_deploy_server_cloud.py`。
   服务端改完即全端生效（客户端直连云服务器，不用等发版）；部署后按老规矩自检（dist/schema 指纹、
   pm2 uptime 对齐、版本键回读、重启后无 error/5xx）。
   > **服务端现在跑在哪（2026-10-06 起）**：**root** + `/apps/server/game-workspace`（腾讯云 `1.117.229.36`）。
   > pm2 是 root 那份（命令要带 `sudo env PM2_HOME=/root/.pm2 pm2 ...`），启动入口是
   > `apps/server/start-server.sh`（内部 `node --env-file=.env` 显式读 `.env`）——
   > **别再直接 `pm2 start dist/main.js`**，那样不读 `.env`，会 crash loop 报 `JWT_SECRET not set`。
   > root 的 SSH 口令登录是**关的**，脚本统一「ubuntu 登录 + 传 ubuntu 可写临时路径 + `sudo` 装进 root 目录」。
   > 数据库 / Redis 容器**没搬**，仍然 bind 老目录 `/home/ubuntu/chunlv/data`，千万别动。
   > 细节见 `docs/DEPLOYMENT.md` 3.4.1.1。
   终端程序客户端更新（例如 `python scripts\_publish_client.py <版本号>` 陪玩端、`python scripts\_publish_cs_client.py <版本号>`）现在也直接打包发布、无需再问；发布后客户端的更新节奏**只按本文顶部《客户端更新规则（老板 2026-12-22 定稿）》执行**：
   开机强制静默更新，更新中点接单/娱乐提示「正在更新」；不再等空闲，也不因接单而跳过。
   发完按老规矩核对线上版本、更新包/安装包 md5、下载接口、客户端是否实际升级；安装包在 `apps/companion-electron/release/win-unpacked`。
   > 注意：跑脚本前先设 `$env:CHUNLV_SSH_PASS`（口令已从脚本里脱敏，见 `scripts/README.md`）。
6. **线上业务开关是老板/店长在界面上的东西，脚本/自动化一律不许改。**（用户明确要求，2026-09-20）
   具体：`blacklist.enabled`（「本店黑名单是否生效」，**店长自己拨**）——2026-09-24 起它是**唯一**的杀进程开关
   （老的全站总开关 `blacklist.auto_kill` 已按老板要求整条移除，代码里再搜不到这个键）；
   老板专属的版本号 / 宽限期类键同理。
   任何脚本、验证流程、维护/复位动作都不得把它改成别的值；测试必须先读原值、测完原样恢复。
   2026-09-20 就发生过两次「脚本顺手把它恢复成开」，把正在打游戏的陪玩进程杀掉，
   老板反复找不到原因。确实要临时改，先跟老板确认，改完回读确认并写进 CHANGELOG。

6. **测试数据用完必删，绝不碰真实业务数据。**（老板明确要求，2026-09-21）
   在线上做任何验证（注册测试账号、建测试单/客户、跑报账、模拟抢单、发消息等）之前，
   先想好怎么收尾；验证完立刻把造出来的数据删干净，**连关联记录一起删**
   （聊天室、群成员、考勤、CompanionPC、聊天消息……），
   不要让老板/客服在界面上看到「测试注册xxx」这类脏数据。
   真实客户 / 订单 / 报账 / 支取 / 聊天记录**一律只读**：
   除非老板点名要删，绝不删除、不改写。
   只读探测（登录、心跳、GET）不留数据；写操作（注册、建单、报账、支取）必须自己收尾。

## Commands

```bash
pnpm install                 # Install all dependencies
pnpm dev:server              # Start Nest.js backend (port 3001)
pnpm dev:web                 # Start React frontend (port 5173)
pnpm build                   # Build all packages (shared → server → web)
pnpm db:migrate              # Run Prisma migrations
pnpm db:seed                 # Seed database with test data
docker compose -f docker/docker-compose.yaml up -d   # Start PostgreSQL + Redis
docker compose -f docker/docker-compose.yaml down    # Stop services
```

## Architecture

```
Browser (React) ──HTTP──▶ Nest.js (Express) ──▶ PostgreSQL + Redis
```

- **Monorepo:** pnpm workspaces (`apps/web`, `apps/server`, `packages/shared`)
- **Auth:** JWT dual-token (access 15min / refresh 7d), 4 roles (OWNER/ADMIN/CS/COMPANION), `RolesGuard`
- **Real-time:** Socket.IO gateway with JWT auth on connect, studio-based room grouping
- **API:** Nest.js on port 3001, `/api/*` prefix, CORS for localhost:8000/5173
- **Frontend:** React on port 8000, Apple-inspired light theme

## Key Files

| File | Purpose |
|------|---------|
| `apps/server/src/app.module.ts` | Root Nest.js module (imports all feature modules) |
| `apps/server/prisma/schema.prisma` | Database schema (11 models) |
| `apps/web/src/router.tsx` | All 14 frontend routes |
| `apps/web/src/theme.ts` | Ant Design custom theme config |
| `packages/shared/src/enums.ts` | Shared TypeScript enums used by all packages |
| `docker/docker-compose.yaml` | PostgreSQL 16 + Redis 7 |
| `docs/ARCHITECTURE.md` | Architecture diagrams (Mermaid) |
| `docs/DEPLOYMENT.md` | Deployment guide |
| `docs/USER_MANUAL.md` | User manual |

## Auto-Maintenance Rules

### After each feature/fix commit, MUST automatically:

1. **Update CHANGELOG.md:** Add the change under `[Unreleased]` using Keep a Changelog format. Group by Added/Fixed/Changed.

2. **Update README.md when:**
   - New endpoints → update API Reference table
   - New pages → update Project Structure
   - New features → update Recent Updates section
   - Dependencies change → update Tech Stack table

3. **Update docs/ when:**
   - New endpoints/features → `docs/ARCHITECTURE.md` (add to diagrams)
   - Deployment changes → `docs/DEPLOYMENT.md`
   - UI/workflow changes → `docs/USER_MANUAL.md`

4. **Auto-commit docs:** `git add` updated docs and commit as `docs: update documentation for <feature>`

### Commit convention (Conventional Commits):
```
feat: <description>     # New feature → Added section in CHANGELOG
fix: <description>      # Bug fix → Fixed section
chore: <description>    # Maintenance → Changed section
docs: <description>     # Documentation
refactor: <description> # Code refactoring
```

### Default accounts (seed data):

| Username | Password | Role |
|----------|----------|------|
| hanlei | 123456 | OWNER (second password: 888888) |
| kefu01 | 123456 | CS |
| zhangsan | 123456 | COMPANION |

## AXME Code

### Session Start (MANDATORY)
Call axme_context at the start of every session.
If it returns "not initialized": offer the user AXME setup, and on consent
EXECUTE the inline setup flow from axme_context / the server instructions
(a sequence of axme_save_decision / axme_save_memory / axme_update_safety /
axme_save_oracle tool calls). Do NOT try to run `axme-code` via the Bash
tool — on plugin installs it is not on PATH.
Do NOT skip — without context you will miss critical project rules.

## RTFM — Indexed Knowledge Base

This project has been indexed with RTFM.

For any **exploratory search** (finding which files/modules/classes are relevant
to a topic), use `rtfm_search` instead of Glob, find, ls, or broad Grep.
Then use `rtfm_expand` to read easily most relevant files/sections.
