# 本 fork 的本地测试（WSL）

这个 fork 的完整数据库测试在 WSL 里跑。Windows 侧只做编辑、`typecheck`、web build 和 Playwright；直接 `npm test` 会缺 `pg_dump`、`sh`、`openssl` 和符号链接/权限能力，得到一批与改动无关的红。

## 入口

在 **Git Bash** 里，从仓库根目录执行：

```bash
bash test-local.sh                    # build + typecheck + 整包
bash test-local.sh tests/hot.test.ts  # 单个数据库测试文件
bash test-local.sh --standalone       # 不连数据库的那批
bash test-local.sh --web              # 构建 + Playwright
```

`test-local.sh` 只是稳定入口，实际工作是 `scripts/fork/wsl-test.sh`：把工作区同步到 WSL 的 `~/project/AIHOT`，在 Linux 里 build、typecheck、跑测试。镜像、数据库副本和首次安装的细节见 `docs/fork/sync-playbook.md` §7。

## 为什么不在 Windows 上跑

- `pg_dump`、`openssl`、`sh` 不在 Windows 的默认 PATH 里；
- 测试要建符号链接、改文件权限；
- 测试库本身跑在 WSL。

这些不是代码问题，换到 Linux 就消失。不要在 Windows 上维护“必红清单”。

## 直接 `npm test` 会怎样

`tests/databases.ts` 在 Windows 上会先抛出：

```text
Database tests run in WSL: from Git Bash run `bash test-local.sh`. See docs/fork/testing.md.
```

这样不会再把环境红当成代码红。`npm run test:web` 不经过这个守卫，可以在 Windows 上跑。`npm run test:standalone` 也不经过它，但其中 `tests/outbound-protocol.standalone.test.ts` 要调用 `openssl`；Windows 上缺这个命令时会红，所以完整跑还是用 `bash test-local.sh --standalone`。

## 前置条件

- WSL 里有 Node 24（镜像用 `~/.local/opt/node` 或 nvm）；
- 镜像 `~/project/AIHOT` 里 `npm ci` 过一次；
- `--web` 需要 Playwright 的系统库：`sudo npx playwright install-deps`。

## 常见问题

- `cygpath: command not found`：在 PowerShell 或 WSL 的 bash 里跑了；改用 Git Bash。
- `wsl: command not found`：Git Bash 的 PATH 里没有 `wsl.exe`；确认从 Windows 的 Git Bash 启动。
- 镜像不在 `~/project/AIHOT`：设 `WSL_MIRROR`。
- 同步后仍看到旧文件：重跑入口；`wsl-sync.sh` 会先同步工作区并刷新镜像索引。
