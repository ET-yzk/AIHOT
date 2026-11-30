# 上游同步操作手册（本站）

记录 2026-11-24 第八次同步（`005bd78`）实际踩到的时间与坑，把每次都要现场想的部分固定下来。
目标不是少验证，是少跑弯路：同一批改动只跑一次全量，红的清单自动和基线比。

## 0. 环境前提

- 测试库地址只在**子 shell** 里从 `.env.local` 取。直接 `. ./.env.local` 会把
  `MODEL_CALLS_ENABLED=false` 和采集开关一起带进 shell，整包会红 200 多条（假红）。
  `scripts/fork/dbtest.sh` 已经封装这一步。
- 本机 12 核，上游默认 `--test-concurrency=6`；全量约 7–10 分钟。想再快可以 `--concurrency 10`
  试，但每个并发文件各自复制一份数据库，先看 Postgres 的 `max_connections`。
- web 测试跑的是 `apps/web/build` 产物，不是源码。改了 `apps/web/app` 必须先
  `npm run build -w @aihot/web`；`apps/web/tests/web-server.ts` 现在会在产物比源码旧时直接报错。

## 1. 拉取与标记

```bash
git -c http.sslBackend=openssl fetch upstream --prune
git checkout main && git merge --ff-only upstream/main
git tag pre-sync-<date>-dev      # 打在当前 dev 上，回滚和做基线都用它
```

## 2. 先拿基线（最重要的一步）

在 `pre-sync-<date>-dev` 上跑一次全量，把红名单存成基线：

```bash
git worktree add ../AIHOT-base pre-sync-<date>-dev
cd ../AIHOT-base && bash scripts/fork/dbtest.sh --db aihot_base_<date>_test
cp 最新 .data/reds-*.txt .data/reds-baseline.txt
```

没有基线就分不清"合并引入的红"和"本来就红 / 环境红"。这次 56 条新红里，一半是本站测试
跟不上上游新语义，一半是表结构变更，只有对着基线才看得出来。

## 3. 合并与冲突

- 在独立 worktree 里合并，主工作区保持能跑。
- 清单：`git diff --name-only --diff-filter=U`；三路对照：
  `git merge-file -p 上游版 基线版 本站版 > .data/testmerge/x.merged.ts`。
- **先把决定写成表再动手**（`D1..Dn`：取谁、为什么、影响哪些文件），贴进 `FORK-CHANGES.md`：

  | 编号 | 冲突 | 取谁 | 理由 |
  |---|---|---|---|
  | D1 | `industry/taxonomy.ts` | 本站整包 + 空 `TAG_DISPLAY` | 上游 11 条 AI 标签映射对本行业无意义 |

- 代码冲突：取上游结构 + 本站语义（如 `links.aihot` → `links.portal`）。
- **测试冲突一次性决定整包取谁的**，不要"先取上游 → 跑 → 再恢复本站"。这次 13 个被上游重写的
  测试文件整包恢复本站夹具版本，再单独补表结构差异，比逐块合并快得多。
- 解完先 `npm run -s typecheck`，再看测试。

## 4. 验证阶梯（每级绿了再进下一级）

1. `npm run -s typecheck`
2. `npm run -s test:standalone`（不需要数据库，快）
3. `npm run -s build -w @aihot/web` → `npm run -s test:web`（Playwright）→ 页面/元数据/文本测试
4. 全量 + 和基线比：
   `bash scripts/fork/dbtest.sh --baseline .data/reds-baseline.txt`
5. 只修 diff 出来的新红，再跑一次全量确认。

## 5. 收尾

- `FORK-CHANGES.md` 记三件事：决策表、代码面的差异与理由、验证数字（通过/失败 + 基线对比）。
- 推送前确认 `origin/dev` 没有别人的新提交；PR 分支（如 #482）需要 rebase 到新 `dev`。

## 陷阱清单

| 症状 | 原因 | 处理 |
|---|---|---|
| 整包测试跑完不退出 | 某个测试留了 handle | 用 `--test-force-exit`（脚本已带）；要追查就去掉它跑一次，看最后完成的是哪个文件 |
| 200+ 条 `Model calls are disabled` | 直接 source 了 `.env.local` | 只在子 shell 里取 `DATABASE_URL` |
| 页面测试一片红 | `apps/web/build` 是旧产物 | 先 build；harness 现在会直接提示 |
| `column "x" does not exist` | 上游删了列 | `grep DROP COLUMN database/migrations/*.sql`，改夹具 |
| 报告/摘要/出口类红 | 上游改了行为 | 看上游同名测试的新断言，按行为改本站断言，别把旧输出钉成永远 |

## 效率规则（减轮次，不减验证）

- 一个程序里批量跑 3–5 条只读诊断（grep/awk/sed），别一条一条来。
- 修一批 → 跑一次子集 → 再修；全量只在最后跑。
- 红名单用 `--baseline` 自动 diff，不手工比对。
- 不为"看一眼"重建产物或重启服务。

## 6. 数据库与产物（2026-11-24 实测）

- **模板库用固定名字**（`aihot_test`）。每换一个名字，setup 都会把一百多个迁移从头跑一遍；而且
  teardown 只删"当前名字"的副本，旧名字的副本会永远留在集群里。这次清掉了历史遗留的 **699 个**。
- 跑完 `npm test` 后，teardown 要逐个 `DROP DATABASE` 一百多个副本，实测要 **1.5–4 分钟**，
  每个 DROP 约 1–2 秒（125 个副本实测 180 秒）。所以：
  - 迭代时用 `bash scripts/fork/dbtest.sh`（默认 `--test-force-exit`，跳过 teardown，整包约 **100 秒**）；
  - 副本攒多了用 `bash scripts/fork/clean-test-dbs.sh` 清（6 并发，实测 6 个 0.2 秒）。
- **测试在 WSL 里跑**（2026-11-26 起）：`bash scripts/fork/wsl-test.sh` 同步到 `~/project/AIHOT` 再跑。
  WSL 里有 `pg_dump`/`pg_restore`、`openssl`，能建符号链接、能执行 shebang 脚本，整包 0 红；
  Windows 只负责写代码。首次准备见文末第 7 节。
- `tests/backup.test.ts` 的两个 drain 用例只在 POSIX 上跑（Windows 的 `process.kill` 是强制结束，
  worker 的 SIGTERM handler 不会执行，没有"drain"可测）。它们的 `finally` 已改成 Windows 安全的
  兜底并断开 IPC —— 以前失败路径会留下 detached 子进程，整个 runner 永远不退出（单独跑该文件 150 秒超时，
  修后 3 秒退出）。
- web 测试跑构建产物；`apps/web/tests/web-server.ts` 现在会在产物比源码旧时直接报错，而不是用旧页面
  答出一片假红。

## 7. 在 WSL 里跑测试（2026-11-26）

开发和编辑仍在 Windows；跑测试时把工作区同步进 WSL 再跑，避开 Windows 缺的东西（`pg_dump`、
`symlink`、`chmod`、`openssl`、shebang 脚本）。

```bash
bash scripts/fork/wsl-test.sh                    # build + typecheck + 整包
bash scripts/fork/wsl-test.sh tests/hot.test.ts  # 单个文件
bash scripts/fork/wsl-test.sh --standalone       # 不连数据库的那批
bash scripts/fork/wsl-test.sh --web              # 构建 + Playwright
```

- 镜像在 `~/project/AIHOT`（ext4）；`wsl-sync.sh` 负责 `rsync`（排除 `node_modules`、`.git`、`.data`、
  `apps/web/build`），并把镜像的 git 索引挪到当前 HEAD（有几条测试读 `git ls-files`）。
- 首次准备：WSL 里装 Node 24 到 `~/.local/opt/node`（官方 tar.xz，不需要 sudo），在镜像里 `npm ci`。
- 测试库的复用：模板 `aihot_test` 跨 run 一直存在，每次 run 只跑增量迁移；每个测试文件从模板复制一份
  `<模板>_f<pid>_test`，跑完丢弃——文件要并行且互不串数据，副本不能跨 run 复用（上一轮的写入会污染下一轮）。
  副本本身便宜（10 MB，`CREATE DATABASE ... TEMPLATE` 约 0.28 秒/个）；贵的是 DROP 的 fsync，
  `tests/databases.ts` 里用 `SET synchronous_commit = off` 把单个 DROP 从约 1.3 秒降到约 0.05 秒。
  第一次 DROP 仍要等内核把刚写入的副本刷盘（30 个副本实测约 40 秒），这份 I/O 省不掉。
  `dbtest.sh` 在 `--test-force-exit` 之后用 `globalTeardown` 清掉本轮副本，集群不会越攒越多；
  被 Ctrl-C 打断时，下一次 run 的 setup 会清。
- Web 测试的系统库只装一次：`cd ~/project/AIHOT && export PATH=$HOME/.local/opt/node/bin:$PATH && sudo npx playwright install-deps`。

## 2026-11-30 这次同步新增的坑

- 镜像索引：`wsl-sync.sh` 在 rsync 后要 `git add -A`。只 `reset --hard` 时索引还是上一次提交的文件表，
  `architecture.test.ts` 会去读上游已删除的 `followups.server.ts`。
- 上游给 SocialData 加了 5xx 重试（默认 15s/30s，`serverErrorRetryDelaysMs`）。老测试里“失败一次”的桩会变成重试成功：
  文件顶部 `serverErrorRetryDelaysMs.fill(0)`；需要持续失败时用跨请求的 flag，不要用一次性的 `failNext`。
- 上游 v1 期号/期报删了本站字段（`kind`/`key`/`title`/`lead`）。合并后先跑 `reports-feed`、`report-issues`，按本站公开契约补回，别改测试。
- 上游按站点名前缀认期号标题；本站自定义期号名（「车载周报」）会被当成标题。按 `· YYYY-Www` 后缀识别。
- 安静期报（周/月）在前台要靠 `report.overview` 兜底；上游版 `ReportPaper` 只渲染 `report.lead`，安静周会空白。


