# 溯格 / SUGRID

基于 Next.js、React 与 SQLite 的机器采购、库存、销售和售后管理系统。

## 启动

### 一体化 Windows 部署

正式服务器建议使用 `tools/server-manager-desktop/src-tauri/target/release/bundle/nsis/` 下生成的 NSIS 安装包。安装包已经包含库存网站和 Node 运行时，不需要服务器安装 Rust、Node.js 或拉取 Git 源码。安装后会注册 `SUGRIDInventory` Windows 服务，固定监听 `3000` 端口；数据库和备份位于 `%ProgramData%\SUGRID\Inventory`，服务开机自动运行。

管理器的“概览、库存服务、数据库备份、日志诊断、一体化更新”页面用于维护该服务。更新通过新的完整安装包完成：安装器会停止服务、备份数据库、校验并替换运行文件，失败时保留旧运行文件和数据库。服务器不需要手动执行 `git pull`。

下面的项目目录启动方式用于开发或旧版回退，不是正式一体化部署流程。

Windows 日常使用可双击项目目录中的 `启动库存服务管理器.cmd`。管理窗口用于启动、停止、重启和定位后台服务，查看日志、检查 Git 更新、备份数据库及执行安全更新。关闭管理窗口不会停止由它启动的服务；重新打开后会按端口和 PID 找回服务状态。

管理器使用生产构建。首次部署或更新后先在窗口中执行“安装依赖”“初始化数据库”和“构建”，再启动服务。管理器托管的服务会记录实际数据库路径；检测到命令行或其他方式启动的服务时，先接管或停止并核实数据库路径，管理器不会猜测或自动覆盖。

在项目目录执行：

```powershell
npm ci
npm run db:init
npm run dev -- --hostname 0.0.0.0 --port 3000
```

生产部署或更新源码时，先停止原服务。下面的 Git Bash / Bash 命令使用 `&&`，任一步失败都会停止后续安装、构建和启动：

```bash
git pull --ff-only origin main &&
npm ci --include=dev &&
npm run db:init &&
npm run build &&
npm run start -- --hostname 0.0.0.0 --port 3000
```

如果更新提示本地 `package-lock.json` 将被覆盖，先备份它，再重新执行上面的更新命令：

```bash
git stash push -m "backup-lock-before-update" -- package-lock.json
```

该备份会保留在 `git stash list` 中；更新后使用仓库的新锁文件，不需要重新应用旧锁文件。不要删除数据库或使用 `git reset --hard` 来解决锁文件冲突。Windows PowerShell 5 不支持 `&&`，可以使用 Git Bash 执行此流程，或手动逐条检查命令退出结果。

`npm start` 使用 standalone 生产服务，独立于桌面服务器管理器。它会把静态资源和数据库初始化文件准备好，并把数据库路径固定解析到项目目录；如在 `.env.local` 或环境变量中设置了 `INVENTORY_DB_PATH`，则使用该路径。`.next` 不随 Git 分发；首次安装、更新源码或清理构建目录后都需要先完成 `npm run build`。构建被 Ctrl+C 中断时会退出 130，必须重新执行并等待命令正常返回，再启动服务。不要删除数据库来解决构建问题。

本机访问 `http://127.0.0.1:3000`，局域网访问 `http://服务器局域网IP:3000`。局域网访问需要主机防火墙允许相应端口。

## 登录与部署协议

会话存储在数据库，浏览器只持有 HttpOnly、SameSite=Lax Cookie。开放注册的账号需经管理员审核；启用分仓管时必须分配至少一个启用仓库。

`SESSION_COOKIE_SECURE` 控制会话 Cookie 是否仅通过 HTTPS 发送：

| 配置 | 行为 |
| --- | --- |
| 不配置 | 根据应用接收到的请求 URL 协议选择；本机、局域网 HTTP 可用 |
| `true` | 仅通过 HTTPS 发送 Cookie；用于 HTTPS 部署 |
| `false` | 允许 HTTP；用于局域网 HTTP 部署 |

可在项目 `.env.local` 或进程环境变量中配置。应用不直接信任 `X-Forwarded-Proto` 等代理请求头。如果反向代理对外提供 HTTPS、对 Next.js 使用内部 HTTP，应显式设置 `SESSION_COOKIE_SECURE=true`。修改环境变量后需重新启动服务。

用户姓名修改及无变化保存保留登录；账号停用、权限变更、实际密码变更会撤销相应会话。本人修改密码后需重新登录。

## 数据库与验证

默认数据库为 `data/inventory.db`；启动时执行幂等版本迁移，保留现有业务记录。通过 `INVENTORY_DB_PATH` 可指定独立数据库，例如自动化测试库。不要将测试数据写入正式数据库。

```powershell
npm run lint
npx tsc --noEmit
npm run build
node scripts/test-account-api.cjs
```

账号接口测试使用独立内存 SQLite，覆盖登录审计、协议 Cookie、审核权限、会话撤销和个人改密，不会打开正式数据库。
