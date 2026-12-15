# luci-app-tunnel-watchdog

EasyTier 隧道守护的 LuCI 插件。把你那份 `tunnel_watchdog.sh` 的全部逻辑（iperf3 测速 + ping 测 RTT → 劣化自动重启 EasyTier → 连环重试 → 熔断）做成了**可编译进固件**的 OpenWrt 软件包，附带一个简洁的状态页和参数页。

适用于 ImmortalWrt 24.10 / OpenWrt 23.05+ 的 LuCI（JS 版前端），x86_64 及其它平台通用。

---

## 一、包内容

```
luci-app-tunnel-watchdog/
├── Makefile                                  # OpenWrt 打包脚本
├── README.md
├── root/
│   ├── etc/
│   │   ├── config/tunnel_watchdog            # UCI 配置（原脚本顶部常量）
│   │   ├── init.d/tunnel-watchdog            # procd 服务（开机自启、异常拉起）
│   │   └── uci-defaults/90_...               # 首次启动初始化
│   └── usr/
│       ├── sbin/tunnel_watchdog              # 守护脚本本体
│       └── share/
│           ├── luci/menu.d/...json           # 菜单注册
│           └── rpcd/acl.d/...json            # 前端权限（读写 UCI、exec、读日志）
└── htdocs/luci-static/resources/view/tunnel_watchdog/
    ├── overview.js                           # 运行状态页
    ├── settings.js                           # 参数设置页
    └── log.js                                # 运行日志页
```

编译后路由器上的位置：脚本在 `/usr/sbin/tunnel_watchdog`，配置在 `/etc/config/tunnel_watchdog`，界面在「服务 → 隧道守护」。

---

## 二、编译进固件（重点）

### 方式 A：放进 `package/` 目录（推荐）

```bash
cd ~/immortalwrt            # 你的 24.10 源码根目录
cp -r /path/to/luci-app-tunnel-watchdog package/
```

```bash
make menuconfig
```

进入路径：

```
LuCI
 └── 3. Applications
      └── <*> luci-app-tunnel-watchdog ....... EasyTier Tunnel Watchdog
```

**按 `*` 编进固件**（不要选 `M`，`M` 只会生成 ipk 而不进镜像）。`iperf3`、`luci-base` 是依赖，会自动勾上。

```bash
make -j$(nproc) V=s
```

出来的镜像（`bin/targets/x86/64/`）里就自带插件、默认开机自启，刷完不用再装任何东西。

### 方式 B：只编包，在现有固件上验证

```bash
make package/luci-app-tunnel-watchdog/compile V=s
ls bin/packages/*/luci/luci-app-tunnel-watchdog_*   # 24.10 出 .ipk，25.12 出 .apk
```

拷到路由器安装（**包必须用同版本 SDK 编**，ipk 装不进 apk 系统）：

```bash
# OpenWrt 24.10 及更早
opkg install --force-reinstall /tmp/luci-app-tunnel-watchdog_1.1.27-1_all.ipk

# OpenWrt 25.12 起（apk）—— 自签包必须带 --allow-untrusted
apk add --allow-untrusted /tmp/luci-app-tunnel-watchdog-1.1.27-r1.apk

/etc/init.d/rpcd restart      # 让菜单/权限生效
```

> 25.12 的产物名是 `<包名>-<版本>-r<release>.apk`（如 `...-1.1.27-r1.apk`），没有 `_all` 后缀，以 `ls` 看到的实际文件名为准。

### 方式 C：不想动源码树，用 feeds 挂外部目录

`feeds.conf` 末尾加一行（路径指向本包**父目录**）：

```
src-link mypkgs /home/user/mypkgs
```

```bash
./scripts/feeds update mypkgs
./scripts/feeds install -a -p mypkgs
make menuconfig     # 同样在 LuCI → Applications 里勾 *
```

### 方式 D：OpenWrt 25.12 起（apk）的四个不同点

25.12 把包管理器从 opkg 换成了 apk。**本包代码不用改**——纯 shell + LuCI JS 视图 + procd + rpcd ACL，这些都是 25.12 仍在用的机制（详见 1.1.24 变更记录），变的只是「怎么装」：

| 事项 | 25.12 的行为 | 你要做的 |
|---|---|---|
| 包格式 | 只认 `.apk`，`.ipk` 装不上 | 用 **25.12 SDK** 编：`make package/luci-app-tunnel-watchdog/compile V=s`，产物在 `bin/packages/*/luci/*.apk` |
| 安装命令 | `apk add --allow-untrusted <文件>` | 自签包不带 `--allow-untrusted` 会报 `UNTRUSTED signature`；装完 `apk info -L luci-app-tunnel-watchdog` 可核对文件 |
| 内置「立即更新」 | 仍然能用（它按文件覆盖，不经过包管理器） | 但它**不会改 apk 的安装记录**：`apk info` 里还是上次装的版本号，下次 `apk upgrade` 可能盖回旧版。想彻底对齐，就用新版 `.apk` 重装一次 |
| sysupgrade 升级 | 只保留配置，不保留第三方包 | 24.10 → 25.12 升完插件会消失（`/etc/config/tunnel_watchdog` 会保留）。两条路：用 25.12 自带的 attended sysupgrade（LuCI 里「Attended Sysupgrade」或 `owut upgrade`）把包重建进镜像；或升完重新 `apk add` |

依赖包名没变：`luci-base`、`iperf3` 在 25.12 里同名且都在官方 feed（`iperf3-3.22-r1.apk`），`DEPENDS:=+luci-base +iperf3` 不用动。

### 三个坑提前说

1. **别放 `feeds/luci/applications/`**：`./scripts/feeds update -a` 会把它覆盖掉。
2. 改了包内容后要 `touch package/luci-app-tunnel-watchdog/Makefile` 再编译，否则 make 可能认为没变化。
3. 只在 `.config` 里手写 `CONFIG_PACKAGE_luci-app-tunnel-watchdog=y` 也行，但建议走 menuconfig 以免漏依赖。

---

## 三、界面

**运行状态页**：服务是否在跑、当前速率、RTT、最近检测时间、判定说明，下面是「当前参数」与「插件更新」两个区块，底部三个按钮——启用守护 / 立即检测 / 重启守护。状态 3 秒刷新，进程状态 10 秒刷新。

**运行日志页**（排在「参数设置」后面）：独立的日志标签页，最近 200 行、每 5 秒自动刷新，底部「清空日志」按钮。日志在 `/tmp`，重启即清空。

**参数设置页**：分组表单，底部只有一排「保存并应用 / 填入默认值 / 放弃修改」。保存把整份配置写入 `/etc/config/tunnel_watchdog` 并放置重载标记，守护进程 1 秒内重读参数，**不重启进程、不打断正在进行的检测**。

### 参数与原脚本的对应关系

| 界面项 | UCI 键 | 原脚本常量 | 默认 |
|---|---|---|---|
| 启用守护 | `enabled` | —（原本靠 cron） | **0（默认不开启）** |
| 检测周期（秒） | `interval` | cron `*/30 * * * *` | 1800 |
| 开机启动延迟 | `startup_delay` | — | 20 |
| 对端 iperf3 地址 | `peer_ip` | `PEER_IP` | 10.10.10.2 |
| 延迟探测目标 | `ping_ip` | `PING_IP` | 10.5.5.1 |
| iperf3 端口 | `port` | `PORT` | 5201 |
| 单次测速时长 | `duration` | `DURATION` | 3 |
| 最低速率阈值 | `threshold` | `THRESHOLD` | 15 |
| 最大延迟阈值 | `rtt_max` | `RTT_MAX` | 200 |
| 参与 RTT 判定 | `rtt_check` | —（新增开关） | 1 |
| 重启后等待 | `settle` | `SETTLE` | 40 |
| 单轮最多重启次数 | `max_attempts` | `MAX_ATTEMPTS_PER_CHECK` | 4 |
| 熔断冷却时间 | `cooldown` | —（新增） | 300 |
| 本端服务停止时自动拉起 | `restart_dead_svc` | —（新增） | 1 |
| 隧道服务脚本 | `easytier_init` | 硬编码 `/etc/init.d/easytier` | 同左 |
| 日志上限（KB） | `log_max_kb` | 1000 行 | 256 |

---

## 四、用之前必须确认的三件事

1. **对端要跑 iperf3 服务端**：`iperf3 -s -p 5201`（或 `-D` 后台常驻）。
2. **本机要有 iperf3**：编译时已作为依赖自动带上；手动装包时记得一并装（24.10 `opkg install iperf3`、25.12 `apk add iperf3`）。
3. **`ping_ip` 要真的能回 ICMP**。如果对端禁 ping，RTT 恒为超时会被判劣化而反复重启——把「参与 RTT 判定」关掉即可（只看速率）。

---

## 五、命令行（不用网页也能管）

```bash
/etc/init.d/tunnel-watchdog start|stop|restart|enable|disable
/usr/sbin/tunnel_watchdog check      # 前台跑一轮检测
/usr/sbin/tunnel_watchdog trigger    # 异步触发一轮（界面按钮走这条）
/usr/sbin/tunnel_watchdog enable     # 置 enabled=1 并 enable+start（界面「启用守护」走这条）
/usr/sbin/tunnel_watchdog status     # 打印状态 JSON
/usr/sbin/tunnel_watchdog clearlog
/usr/sbin/tunnel_watchdog version    # 打印后端版本号

/usr/sbin/tunnel_watchdog_update check   # 查 GitHub 有无新版，输出一行 JSON
/usr/sbin/tunnel_watchdog_update apply   # 下载并安装最新版（只覆盖程序文件）
```

运行时文件都在 `/tmp`：`tunnel_watchdog.log` / `.status.json` / `.state` / `.lockdir` / `.failts`。

---

## 六、相比原脚本的改动

- 参数全部 UCI 化，网页可改，不用再改脚本。
- 从「cron 定时执行」改成 **procd 托管的常驻循环**（异常自动拉起，开机延迟等待网络就绪）。
- 新增 `/tmp/tunnel_watchdog.status.json` 供前端展示（原脚本只有日志）。
- **测不出结果时按「不可达」跳过本轮**，不再当成 0 Mbps 去触发重启（原逻辑遇到 iperf3 被 kill/超时会误判）。
- 新增熔断冷却，避免对端长期异常时每分钟重启一次。
- 重启的是可配置的服务脚本，不再只认 easytier。

---

## 六之二、1.1.0 变更记录

| 类型 | 内容 |
|---|---|
| 修 BUG | `measure_rtt()` 原先无条件调用 `timeout`。OpenWrt 24.10 的 busybox **默认不编 timeout**（`CONFIG_BUSYBOX_DEFAULT_TIMEOUT=n`），命令不存在时 ping 输出为空 → RTT 恒为 9999 → 每轮必判劣化、每轮都重启 EasyTier。现在和测速一样先探测再决定是否使用。 |
| 修 BUG | `unlock()` 里 `trap - EXIT INT TERM` 会把守护进程的退出处理一起撤销，**首轮检测之后就再也不会清理 PID 文件与状态**。改成只撤销 EXIT，并把 INT/TERM 重新装回。 |
| 修 BUG | 在检测中途停止守护进程会残留 `/tmp/tunnel_watchdog.lockdir`，导致下一轮最长空转 5 分钟。退出处理里补了清锁。 |
| 省流量 | 首次采样已达标就不复测，低于阈值才复测取较优值。正常路径每轮 iperf3 从 2 次降到 1 次，**流量直接减半**（30 分钟周期约省 5 GB/天）。 |
| 补功能 | 对端不可达时先用 `ubus` 查本端隧道服务是否仍在运行：**已停止 → 重启本地服务**；对端真关机（本端服务正常）→ 保持跳过，不误动作。这就是原脚本「本端 EasyTier 崩了反而永远不修」的漏洞。 |
| 加固 | `port` / `duration` / `settle` / `max_attempts` / `cooldown` / `interval` 全部做数值钳位，手改 uci 填进非法值也不会把 `-t 0`（无限跑）传给 iperf3。 |
| 加固 | 状态阈值（`threshold`/`rtt_max`）非数字时退回默认值，避免 `a+0` 当 0 处理导致全员判劣化。 |
| 优化 | 日志上限值只读一次 uci（原来每写一行日志都 fork 一次 uci）。 |

---

## 六之三、1.1.1 变更记录（界面问题）

| 类型 | 内容 |
|---|---|
| 修 BUG | 设置页出现**两排「保存并应用」**。`luci.js` 的 `renderPageActions()` 只要视图定义了 `handleSave`/`handleSaveApply`/`handleReset` 任一（基类默认就有），就会自己再渲染一排 `cbi-page-actions`。改为只用框架那一排，删掉自定义按钮组；只读的概览页显式把三个 `handle*` 置 `null`（官方注释给的做法）关掉底部栏。 |
| 修 BUG | 点「保存并应用」**一直转圈**。原实现在 `handleSave` 里自己调了 `uci.apply()`，框架的 `handleSaveApply` 随后又调 `ui.changes.apply()`，此时已无待应用项，等待流程不返回。现在 `handleSave` 只做 `uci.save()`，apply 交给框架。 |
| 说明 | 前端不再自己 `fs.exec` 重启服务：`uci.apply` → `/sbin/reload_config` → 本包 `procd_add_reload_trigger` 会重载实例；即使没触发，守护每轮都重读 uci，参数下一轮自动生效。 |
| 新增 | 概览页「启用守护」按钮 + `tunnel_watchdog enable` 子命令：一键 `enabled=1` + `enable` + `start`，解决「uci-defaults 因找不到 EasyTier 脚本自动停用」后只能去命令行改的窘境。 |
| 改进 | 未运行时横幅区分「已停用」与「未运行」；当前参数表在配置读不到时回退到内置默认值，不再全显示「—」。 |

---

## 六之四、1.1.2 变更记录（保存链路重写）

| 类型 | 内容 |
|---|---|
| 修 BUG | **1.1.1 的做法不成立**：把保存交给框架底部栏后，`ui.changes.apply()` 在本页已 `uci.save()` 的情况下仍可能拿不到待应用项，按钮照样转圈；而且只要设备上残留旧 JS，框架那排会再出现一次。本版改为**页面自己渲染唯一一排按钮**，并把 `handleSave`/`handleSaveApply`/`handleReset` 显式置 `null`，从根上不允许框架再插一排。 |
| 修 BUG | 保存改为确定的四步：`uci.set` → `uci.save()`（把改动落到设备 `/tmp/.uci`）→ `uci.apply(30)`（提交并自动 `confirm`）→ `/etc/init.d/tunnel-watchdog restart`。不再经 `ui.changes`，不会再出现无限等待；任一步失败都会弹红色提示而不是转圈。 |
| 修 BUG | 配置节不存在时先 `uci.add(CONFIG,'settings','settings')`。LuCI 的 `uci.set()` 有守卫：节不存在或未 `load()` 过会**静默丢弃**改动，表现为「点了没反应」。 |
| 改进 | `uci-defaults` 自动识别 `easytier` / `easytier-core` / `easytier-ng` / `easytier-client` / `easytier-server`，只有全都找不到才停用守护。`tunnel_watchdog enable` 与 `restart_target()` 也用同一套兜底，脚本名不同不再导致「永远不修复」。 |
| 提示 | 升级后必须**强制刷新浏览器**（`Ctrl+Shift+R`）：LuCI 资源的 `?v=` 取自固件构建版本，换 JS 不会改变 URL，不清缓存会一直跑旧代码。 |

---

## 六之五、1.1.3 变更记录（真正的转圈元凶）

| 类型 | 内容 |
|---|---|
| 修 BUG（关键） | `settings.js` 里 `fs.exec(INIT, ['restart'])` 用到的 `INIT` **从来没有定义过**。点「保存并应用」走到最后一步必然抛 `ReferenceError: INIT is not defined`，前端表现为按钮一直转圈 + 报「保存失败」。本版补上 `INIT = '/etc/init.d/tunnel-watchdog'`。 |
| 修 BUG | `uci-defaults` 不再在「找不到 EasyTier 脚本」时把 `enabled` 改成 `0`。旧逻辑每次刷机都执行一遍，留下 `option enabled '0'`，导致守护永远不启动、界面却看不出异常。现在只在 `logread` 里提示。识别逻辑也放宽为按文件存在判断并顺手补执行位。 |
| 加固 | 设置页与概览页都直接重写 `addFooter()` 返回空片段，**不依赖** `handle* = null` 的版本行为差异，从根上不会再出现第二排按钮。 |
| 改进 | 两个页面标题下都显示**插件版本号**，一眼就能确认路由器上跑的是哪一版 JS（判断固件是否真的更新了）。 |
| 改进 | 设置页在 `enabled=0` 时顶部显示黄色提示条；保存时若勾选了「启用守护」，会顺手 `/etc/init.d/tunnel-watchdog enable` 保证开机自启。 |
| 改进 | 重启守护失败时弹黄色告警并带上 `stderr`，不再吞掉错误。 |

---

## 六之六、1.1.4 变更记录（破浏览器缓存）

| 类型 | 内容 |
|---|---|
| 修 BUG（关键） | LuCI 静态资源的 `?v=` 取自 **LuCI 自身版本号**（`luci.version`，如 `24.10-...`），与本包版本无关。重编固件后 `settings.js` 的 URL 一字不变，浏览器会持续命中旧缓存 —— 表现为「包已经是 1.1.3，界面却还是旧版：两排按钮、点了转圈」。本版把视图文件改名为 `settings_v14.js` / `overview_v14.js` 并同步 `menu.d` 的 `path`，**URL 变化即强制重新下载**。 |
| 铁律 | 以后凡是改前端 JS，必须同时改文件名（或至少改 `menu.d` 的 `path`），否则老用户永远看到旧界面。 |
| 自检 | 两个页面标题下都印「插件 v1.x.y」。看不到版本号 = 跑的是旧 JS，不是固件没更新。 |

---

## 六之七、1.1.5 变更记录（保存流程砍到只剩 1 个 RPC）

| 类型 | 内容 |
|---|---|
| 修 BUG（关键） | 「保存并应用」仍然转圈。根因不是 JS 报错，而是 `uci.apply()` 本身不返回：rpcd 的 `uci apply` 会**同步广播 `config.change` 并等待所有订阅者（各服务的 reload）执行完**，只要系统里任何一个服务的 reload 卡住，这个 RPC 就永远不回来，前端只能一直等。 |
| 改法 | 保存链路彻底重写：前端只发 **1 个 RPC** —— `/usr/sbin/tunnel_watchdog save <k=v> ...`，由脚本内部完成 `uci revert` → `uci set` → `uci commit` → `init enable`（仅启用时）→ `init restart`。不再碰 `uci.apply` / `ui.changes`。 |
| 兜底 | 前端给这次 RPC 加了 **25 秒硬超时**（`Promise.race`）。哪怕 RPC 真的不返回，按钮也会在 25 秒内解锁并提示「请求仍在上游执行，请刷新确认」，**物理上不可能无限转圈**。 |
| 取舍 | 由此「保存并应用」只提交本插件的配置并重启本守护，不再广播全局 `config.change`——别的服务不会被顺带 reload，行为更可预期。 |
| 自检 | 页面标题下印「插件 v1.1.5」；按钮点击后应在 1~3 秒内弹绿色提示并自动刷新。 |

---

## 六之八、1.1.6 变更记录（保存慢的真正原因：重启是同步阻塞的）

| 类型 | 内容 |
|---|---|
| 定位 | `/etc/init.d/tunnel-watchdog running` 在命令行只要 0.08 秒，说明 RPC 通道没坏。真正卡住的是 `restart`：**`stop` 必须等旧守护进程退出**，而它可能正在跑 iperf3、或 de 在 `settle 40` 里等待，一轮最长 60~90 秒。这段时间网页那次 `exec` 一直挂着，按钮就一直转圈 —— 它不是死锁，是在等一个本来就慢的操作。 |
| 修 BUG | `tunnel_watchdog save` 里的重启改为**后台执行**（`( sleep 1; init restart ) </dev/null >/dev/null 2>&1 &`）。fd 全部重定向后 exec 立即拿到 EOF，保存按钮 1 秒内返回。 |
| 修 BUG | 概览页「当前参数」三行永远显示「—」：这些值在 `render()` 里用 `setText()` 写，但渲染阶段节点还没挂到文档上，`getElementById()` 全是 null，写入静默丢弃。改为**构建单元格时就把值写进去**；「守护进程」「速率」「RTT」等初始值同样处理，不再等 3/10 秒轮询补。 |
| 改进 | 概览页「重启守护」不再回等 exec（同样会被 settle 阻塞），点了立刻提示并在完成后自动刷新。 |
| 提示 | 你的日志显示看门狗本身工作正常：`劣化 2.05 Mbps → 重启 easytier → 恢复 63.10 Mbps`，说明 EasyTier 链路确实会掉速、脚本确实修回来了。 |

## 六之九、1.1.7 变更记录（保存彻底不经过 exec / uci apply）

| 类型 | 内容 |
|---|---|
| 根因 | 前几版不管怎么绕，保存终究要 `exec` 一个脚本或走 `uci apply`，那条链路只要有一环慢/不回，按钮就一直转圈（`ui.createHandlerFn` 会一直等着 promise 落定）。 |
| 重写 | 「保存并应用」现在只做 **两次纯文件写入**：`fs.write('/etc/config/tunnel_watchdog', 完整配置)` + `fs.write('/tmp/tunnel_watchdog.req', 时间戳)`。**不 exec、不 uci.apply、不 restart**，写完还回读一次做校验。理论上不存在能卡住的动作。 |
| 后端 | 守护进程分段休眠里检查 `/tmp/tunnel_watchdog.req`：读到就重读配置、按新周期继续（不会因为保存而额外跑一轮测速）。 |
| 后端 | `start_service()` 改为**始终把实例交给 procd**，`enabled=0` 时守护进程进入「待机」而不是不启动。这样「启用/停用」只改配置文件就立刻生效，**永远不需要重启服务**——这也是能彻底砍掉 restart 的前提。 |
| 界面 | 概览页四个按钮全部「发出即返回」，不再等后台（后台可能在测速/等 settle，最长一分钟）。待机时「守护进程」显示「运行中（待机，已停用检测）」。 |
| ACL | 新增 `/etc/config/tunnel_watchdog` 写权限、`/tmp/tunnel_watchdog.req` 读写权限。**这一版必须同时更新 acl.d，否则保存会报 Permission denied**。 |
| 自检 | 标题下印「插件 v1.1.7」；点保存应在 **1 秒内**弹绿色提示并自动刷新。命令行等价验证：`tail -3 /tmp/tunnel_watchdog.log` 出现「检测到配置变更，按新参数继续」。 |

## 六之十、1.1.8 变更记录（甩开框架的按钮 spin，保存过程写在页面上）

| 类型 | 内容 |
|---|---|
| 定位 | LuCI 的 `ui.createHandlerFn()` 会给按钮加 `spinning` 并 `disabled=true`，直到处理函数返回的 promise 落定。**只要有一环不落定，按钮就永久转圈**，这与后端快不快无关。前几版一直在这条语义下改后端，方向受限。 |
| 重写 | 三个按钮改为**自己创建、自己 `addEventListener`**，完全不经 `createHandlerFn`：不存在框架托管按钮状态这条路径。 |
| 兜底 | 点击后 **2 秒无条件解锁**按钮；6 秒内没走完还会在页面写一行「6 秒仍未返回」。物理上不可能再出现"一直转圈"。 |
| 可视化 | 页面底部新增保存日志：`① 校验通过（16 项）→ ② 写入 /etc/config（xxx 字节）→ ③ 写入成功，回读校验 → ④ 回读 xxx 字节 → ⑤ 已通知重载`，失败则显示 `✗ 失败：PermissionError/…`。**卡在哪一步、什么错，截图即可定位**。 |
| 说明 | 保存仍是 1.1.7 的两次纯文件写入（无 exec / 无 uci.apply / 无 restart）。 |

## 六之十一、1.1.9 变更记录（真正的原因：一个大小写笔误）

| 类型 | 内容 |
|---|---|
| **根因** | `settings.js` 里声明的是 `var IPV4 = /.../`，而 `validate()` 写的是 `IPv4.test(s)`。点「保存并应用」→ 校验第一个 IP 字段就抛 `ReferenceError: IPv4 is not defined`。异常在 `ui.createHandlerFn` 里是**同步抛出**的：`t.classList.add('spinning')` 已经执行，而 `Promise.resolve(fn.apply(...)).finally(...)` 这一行根本没机会执行 → 按钮永久转圈、`fs.exec`/`fs.write` 一次都没跑过。这个笔误从 1.1.0 就在，前面所有「后端卡住」的判断都是被它误导的。 |
| 修复 | `IPv4` → `IPV4`。 |
| 验证 | 用 Node 桩环境**真正执行**两页视图：`render()` 正常、`doSave()` 写出完整配置并写入重载标记、`validate()` 能正确拦住非法 IP 与空值、概览页四个按钮调用的命令都正确。此前只做 `node --check`（语法）检查，抓不到运行时 ReferenceError。 |
| 附带 | 1.1.8 的「保存过程写在页面上」正是揪出这个错误的关键：页面上直接打印了 `✗ 异常：IPv4 is not defined`。该日志保留。 |

## 六之十二、1.1.10 变更记录（只修三处会出错的缺陷，前端未改动）

| 类型 | 内容 |
|---|---|
| 修 BUG | `measure_speed()` 的硬超时由写死的 15 秒改为 `duration + 10`。原先 duration 允许设到 60，一调大 iperf3 必被 kill → 输出为空 → 判「对端不可达」，看着像隧道坏了，实为超时太短。 |
| 修 BUG | 重启后的复测补判 `-2`（本机缺 iperf3）。原先 `-2` 被当成「速度 -2 Mbps」→ 判劣化 → 白白重启隧道 4 次。现在立即停手并写 `no_tool` 状态。 |
| 修隐患 | `init.d` 的 `reload_service()` 由 `stop` + `start` 改为**只写 `/tmp/tunnel_watchdog.req`**。原先任何 `uci commit tunnel_watchdog` 都会经 reload trigger 停/启守护，而停止要等守护退出（测速或 wait settle，最长一分钟）——正是「按钮转圈」的那条老路径。现在 reload 恒定毫秒级返回，守护自己重读配置。 |
| 新增 | `tunnel_watchdog version` 子命令（后端 1.1.10）。界面上的「插件 v1.1.9」是前端文件里的常量，本次前端未改动（避免再走改名 + 强刷流程），所以页面版本号仍显示 1.1.9；要确认后端版本用该命令。 |

验证方式（桩程序实跑，非仅语法检查）：duration=3/30/60 时 timeout 实收 13/40/70；PATH 内无 iperf3 时 `measure_speed` 返回 -2；模拟「首轮低速、随后 iperf3 消失」时只重启 1 次并落 `no_tool`；`reload_service` 0.11 秒返回且只生成标记文件。

## 六之十三、1.1.11 变更记录（默认不开启）

| 类型 | 内容 |
|---|---|
| 改默认值 | `enabled` 默认由 `1` 改为 **`0`**：全新安装/全新刷机后守护进程处于「待机」——不做测速、不重启任何服务，必须在「运行状态」点一次「启用守护」（或在参数设置勾选后保存）才开始周期检测。 |
| 为什么不是「完全不启动」 | 1.1.7 起保存链路是「前端直接写配置文件 + 守护进程读标记」，前端不 exec 任何命令。若 `enabled=0` 时连 procd 实例都不创建，那么「勾选启用并保存」就没有任何进程去读这个变更，启用会失效。所以保留待机实例（`start_service()` 始终交给 procd），用配置控制是否检测。 |
| 想彻底不运行 | `/etc/init.d/tunnel-watchdog disable` 后重启（不建立 `/etc/rc.d` 链），或刷机时不在 menuconfig 里选该包。 |
| 注意 | `/etc/config/tunnel_watchdog` 是 conffile。**已在用旧配置的设备刷机后仍会保留原来的 `enabled` 值**，新默认值只对全新安装/删除过该文件的设备生效。 |
| 文档 | 修正「参数设置页」一段过时描述（还写着用 LuCI 原生底部栏、保存后自动重载服务，那是 1.1.0 的行为）。 |

## 六之十四、1.1.12 变更记录（界面版本号自动跟随后端）

| 类型 | 内容 |
|---|---|
| 改进 | 页面上的版本号不再是一个写死在 JS 里的常量：渲染时先用本文件的版本，再**纯文本读取** `/usr/sbin/tunnel_watchdog` 顶部的 `VERSION=`（`fs.read`，不执行任何命令）。两处一致只显示 `插件 v1.1.12`；不一致则显示 `插件 v1.1.12 · 后端 1.1.11`，并把明细放进鼠标悬停提示。以后只更新后端、不动前端时，界面显示的依然是真正在跑的版本。 |
| 版本对齐 | `PKG_VERSION` / 后端 `VERSION` / 前端 `VER` 三者统一为 **1.1.12**。 |
| 命名约定 | 视图文件名改为带完整版本号：`settings_v1_1_12.js` / `overview_v1_1_12.js`（此前是 `_v19` 这种简写，11 之后容易读错）。目的仍是绕开 LuCI 静态资源 `?v=` 取自固件版本所导致的浏览器缓存，**每次改前端必须同时改文件名与 `menu.d` 的 path**。 |
| 验证 | Node 桩环境实跑两页：后端为 1.1.11 时 span 文本 = `插件 v1.1.12 · 后端 1.1.11`；后端也是 1.1.12 时为 `插件 v1.1.12`；保存/校验/四个按钮调用均正常。 |

## 六之十五、1.1.13 变更记录（界面里检查更新 / 一键更新）

| 类型 | 内容 |
|---|---|
| 新增 | **插件更新** 区块（1.1.17 起位于「运行状态」页的「当前参数」下方）：显示本机版本与 GitHub 上最新版本，两个按钮 —— 「检查更新」只查不动文件，「立即更新」下载并安装。 |
| 新增 | `/usr/sbin/tunnel_watchdog_update`：`check` 输出一行 JSON（本机版、远端版、是否有新版）；`apply` 下载并安装。版本号取自后端脚本的 `VERSION=` 与远端 `Makefile` 的 `PKG_VERSION`，纯数字比较。 |
| 下载 | 依次尝试 5 个地址：`raw.githubusercontent.com` → `cdn.jsdelivr.net`（jsDelivr 的 GitHub 镜像）→ `raw.gitmirror.com` → `ghfast.top` → `gh-proxy.com`。任一成功即止，全部失败会明确报「无法访问 GitHub」，不会静默什么都不做。 |
| 更新范围 | 视图 JS、`/usr/sbin/tunnel_watchdog`、`/etc/init.d/tunnel-watchdog`、菜单 JSON、ACL JSON，以及更新工具自身。**`/etc/config/tunnel_watchdog` 永不覆盖**（你的参数和 `enabled` 保持原样）。旧版本的视图文件会被清掉，不堆积。 |
| 安全 | 每个文件下载后校验（视图须含 `view.extend`、后端须含 `VERSION=`、init 须含 `start_service`、ACL 须含包名），大小与内容都不对就中止，不会装半套。脚本一律先写 `.new` 再 `mv`，正在运行的旧脚本不会被写坏。 |
| 生效 | 安装后清 `/tmp/luci-indexcache*` 并 `rpcd restart`，后台重启守护进程加载新后端；前端文件名带版本号，所以刷新一定拿到新页面，不受浏览器缓存影响。 |
| 界面 | 两个按钮都不经 `ui.createHandlerFn`；检查 30 秒、更新 120 秒各有硬超时，超时也只会提示，不会永久转圈。过程逐行写在页面上（访问哪个镜像、装了哪些文件、结论），失败截图即可定位。 |
| **首次例外** | 自更新工具本身要靠 1.1.13 才装得上。所以**这一次仍要手工传一次文件**，之后就能用按钮了。 |

## 六之十六、1.1.14 变更记录（勾了「启用守护」却一直显示「空闲待机」）

| 类型 | 内容 |
|---|---|
| 现象 | 「参数设置」里勾上「启用守护」并保存，配置确实写进去了（`option enabled '1'`，页面也不再提示停用），但「运行状态」长时间停在 **空闲待机 / 判定说明：守护已停用**，也不做检测。 |
| 根因 | 旧版守护循环里有个 `reload_pending` 标记：界面每保存一次，就把**下一轮检测整个跳过**，而「跳过」这条路径**不写状态文件**。于是保存后状态文件里留着的仍是上一轮写下的 `idle`，界面每 3 秒轮询读到的都是它 —— 看起来就是"启用了没生效"。更糟的是这个标记会**跨过停用状态残留**：先存一次停用（标记留下）、再存一次启用，启用后的第一轮必然被吞掉，最长要等满一个检测周期（默认 30 分钟）才恢复。 |
| 修复 | 删掉「跳过一轮」这套逻辑。现在改配置 → **10 秒后立刻按新参数跑一轮**；停用则立刻转待机。 |
| 新增状态 | `checking`（正在检测…，一轮开始就写，界面不再干等旧状态）、`armed`（参数已更新，10 秒后开始检测）。等待期间每 30 秒刷新一次「下次检测」时间，界面按它显示倒计时 —— 守护是否还活着一眼可见。 |
| 状态文件 | 新增 `check_ts`（最近一次真正检测完成的时间）与 `next`（下次检测时间）。中间状态不再把上一轮的速率/RTT 覆盖成「—」。 |
| 开关复核 | 等待期间每 5 秒重读 `enabled`：命令行 `uci set/commit` 不会留重载标记，以前要等满一个周期才生效，现在 5 秒内就跟随。 |
| 界面 | 「实时状态」多一行 **下次检测**；「最近检测时间」改读 `check_ts`（没测过就是「—」，不再拿待机时间冒充）。若配置里是启用、后台却仍报待机，顶部提示条会直接写「点『重启守护』让配置立即生效」。 |
| 自检 | 用 Node 桩 + 假 `uci`/`iperf3`/`ping` 实跑了三条路径：停用→启用（立即检测）、保存改参数（10 秒后新轮）、直接改 `enabled=0`（5 秒内转待机），状态与日志均符合预期。 |

## 六之十七、1.1.15 变更记录（点「立即更新」报 request timeout）

| 类型 | 内容 |
|---|---|
| 现象 | 检查更新能查到 `v1.1.14`，点「立即更新」却报 **更新失败：请求 request timeout**，版本号没变。 |
| 根因 | LuCI 的 RPC（经 rpcd 的 `file.exec`）有 **20 秒上限**，而一次完整安装要 20~60 秒（5 个镜像逐个试 + 6 个文件），必然超时；更糟的是旧代码在结尾**同步执行 `/etc/init.d/rpcd restart`**，那会杀掉正在跑本次更新的 rpcd 子进程 —— 界面于是收到 timeout，**文件其实已经装好**，纯属误报。 |
| 修复 | 网页按钮改为 `apply --bg`：**提交后台任务立刻返回**，界面只轮询 `/usr/sbin/tunnel_watchdog` 里的 `VERSION=`，版本一变就是装完了（最多等 3 分钟），再自动刷新。命令行 `apply` 仍是同步的，SSH 里能看完整输出。 |
| 重启顺序 | 守护进程重启（procd 托管，安全）先做；`rpcd` **只在 ACL 内容真的变了时**才重启（用 `cmp` 比对），菜单与视图只靠清 `/tmp/luci-indexcache*` 就生效。重启放在结论输出之后，万一进程被带走，结论也已送到对端。 |
| 输出 | 后台模式的完整输出写 `/tmp/tunnel_watchdog_update.log`（SSH 里 `cat` 就能看）；失败时界面提示里也会给出这条命令。 |
| 自检 | 用假镜像实测：`apply --bg` 1.5 秒返回 `started`；同步 `apply` 从 1.1.14 升到 1.1.15，旧视图文件被清掉、菜单指向新文件名、ACL 未变时明确打印「不重启 rpcd」；再跑一次输出 `already-latest`；改过 ACL 后正确打印「有变化，稍后重启 rpcd」。 |
| 注意 | **1.1.14 及更早的网页按钮仍会报这个 timeout**（那时代码就是同步跑的）。从那一版升到 1.1.15 的**这一次**按钮会报超时、随后被踢回登录页（旧脚本结尾同步重启 rpcd，清掉登录会话），但文件其实已经装好；重新登录后就是 1.1.15。**从 1.1.15 起按钮不再超时、也不会被踢。** |
| 打包修复 | `Makefile` 里装视图 JS 的两行仍写着 `v1_1_13.js`（1.1.12 定下"每次改前端就改文件名"的规矩后，这里没跟着改）——**编固件/装 ipk 会装进旧文件名，菜单却指向新名字**。改用 `*.js` 通配符，以后改名不会再漏。 |

## 六之十八、1.1.16 变更记录（去掉顶部「发现新版本」通知）

| 类型 | 内容 |
|---|---|
| 去掉 | 点「检查更新」时不再往页面顶部弹通知（发现新版本 / 已是最新 / 检查失败）。结果只在「插件更新」区块内的日志与「GitHub 上最新」一行显示。 |
| 说明 | 页面被踢回登录页是 **1.1.14 的旧更新脚本**结尾同步 `rpcd restart` 清掉了 rpcd 内存里的登录会话；1.1.15 起已改为 ACL 内容真变化才重启，本次 1.1.16 的 ACL 未变，用按钮升级不会再掉线。 |
| 自检 | Node 桩验证：检查更新后页面通知为 0 条，区块内仍显示「发现新版本」文字；假镜像实测 `apply --bg` 后台安装到 1.1.16。 |

## 六之十九、1.1.17 变更记录（更新模块移位、去掉版本括注与日志通知）

| 类型 | 内容 |
|---|---|
| 移位 | 「插件更新」区块从「参数设置」页移到「运行状态」页，位置在「当前参数」下方、「运行日志」上方；设置页不再有该区块。 |
| 去掉 | 概览页标题下的说明文字不再显示「（插件 v1.1.17）」。版本号只在「插件更新」区块的「本机版本」一行显示。 |
| 去掉 | 点「清空日志」后不再在页面顶部弹「日志已清空」通知，日志框内仍显示「(日志已清空)」。 |
| 自检 | Node 桩验证：区块顺序为 实时状态 → 当前参数 → 插件更新 → 运行日志；说明文字不含版本号；清空日志与检查更新的顶部通知均为 0 条；设置页无「插件更新」标题。 |

## 六之二十、1.1.18 变更记录（点立即更新不再确认、不再卡住、排版统一）

| 类型 | 内容 |
|---|---|
| 去掉 | 点「立即更新」不再弹浏览器确认框，按下即开始安装。 |
| 判完成 | 更新工具新增 `result` 子命令：读取后台日志里的结论（`OK x.y.z` / `ERR 原因` / 最后一行进度 / `NONE`）。网页每 2 秒问一次，拿到 `OK` 立即刷新；同时仍读后端 `VERSION=` 兜底。**等满 3 分钟无论结果都自动刷新一次**，不会再出现「一直等到手动刷新」。 |
| 排版 | 「插件更新」改用与「当前参数」相同的 `table.table / th / td` 结构，行线与背景一致，不再是一排悬空的表单行。 |
| 注意 | 升级到 1.1.18 的**这一次**，设备上还是 1.1.17 的旧工具（没有 `result`），只能靠版本号判断；装好后仍会自动刷新，最多等满 3 分钟。 |
| 自检 | 桩测四种 `result` 输出正确；网页成功路径拿到 OK 后自动刷新、无顶部通知；失败路径解锁按钮并报原因；超时路径 3 分钟后自动刷新。 |

## 六之二十一、1.1.19 变更记录（日志独立成页、更新按钮归位、等满 1 分钟）

| 类型 | 内容 |
|---|---|
| 新页 | 原先挂在「运行状态」页底部的**运行日志**独立成一页，标签栏顺序变成 运行状态 → 参数设置 → **运行日志**。日志页显示最近 200 行、每 5 秒自动刷新，页面底部保留唯一的「清空日志」按钮。 |
| 精简 | 「运行状态」页不再读日志文件（`/tmp/tunnel_watchdog.log` 可能有上百 KB，原来每 10 秒读一次纯属浪费 RPC）；底部按钮只剩 启用守护 / 立即检测 / 重启守护。 |
| 修排版 | 「插件更新」表里「操作」这一格原来给 `td` 加了 `display:flex` —— 这会让它不再是表格单元格，按钮被挤到左边界，跟上面几行的值不在同一竖线上。改用行内元素排布，按钮回到与上方数值相同的位置。 |
| 调时长 | 点「立即更新」后的等待上限从 3 分钟改为 **1 分钟**（等满仍未拿到结论也会自动刷新一次），失败时仍会解锁按钮并给出原因。 |
| 自检 | Node 桩：概览页区块顺序 实时状态 → 当前参数 → 插件更新（无日志区块、无清空按钮）；「操作」单元格无 flex、按钮在行内元素里；等待上限实跑为 60 秒且到点自动刷新；日志页渲染、清空（exec `clearlog`）与占位文案正常，且不弹顶部通知。 |

## 六之二十六、1.1.24 变更记录（OpenWrt 25.12 / apk 适配）

| 类型 | 内容 |
|---|---|
| 结论 | 25.12 上**代码可以直接跑**。视图只 `require view / fs / poll / ui / uci`，而 25.12 已把 `view`、`poll`、`dom`、`session`、`request`、`baseclass` 内联进 `luci.js` 的 `const classes = {...}`，`require` 直接命中、不再单独发请求（所以 25.12 的 `htdocs/luci-static/resources/` 里反而看不到 `view.js`/`poll.js`）。菜单 `menu.d`、`rpcd` ACL、`fs.exec`、procd、`ubus call service list` 也全部沿用。 |
| 版本号 | 1.1.23 → 1.1.24（Makefile / 后端 `VERSION` / 三个视图文件名 / `menu.d` 四个 path，四处对齐）。 |
| 提示文案 | 「缺下载工具」「缺根证书」「未装 iperf3」不再写死 `opkg`：新增 `pkg_mgr` / `hint_pkg`（更新工具）与 `pkg_hint`（后端），按本机有 `apk` 还是 `opkg` 自动给出 `apk add x` / `opkg install x`；两者都没有时退化成「安装软件包 x」。 |
| 文档 | README 增加「方式 D：OpenWrt 25.12 起（apk）的四个不同点」：apk 包名与 `--allow-untrusted`、内置更新与 apk 记录不一致、sysupgrade 会丢第三方包、attended sysupgrade / `owut`；方式 B 的命令按 24.10 / 25.12 分开写。 |
| 打包 | Makefile **不需要改**：`PKGARCH:=all` 在 apk 下由 `package-pack.mk` 转成 `arch:noarch`；`Package/.../conffiles` 会转成 apk 的 `/lib/apk/packages/<pkg>.conffiles`（等价保护）；`postinst` 里的 `IPKG_INSTROOT` 在 apk 下仍会导出。 |
| 依赖 | `luci-base`、`iperf3` 在 25.12 同名同源（`iperf3-3.22-r1.apk`），`DEPENDS:=+luci-base +iperf3` 不动。 |
| 自检 | 三个脚本 `sh -n` 通过、三个视图 `node --check` 通过；用假 `PATH` 造出「只有 apk」「只有 opkg」「都没有」三种环境，`pkg_hint` / `hint_pkg` 分别输出 `apk add iperf3`、`opkg install iperf3`、「安装软件包 iperf3」；并对照 25.12 分支源码核对了 `luci.js` 内置类、`package-pack.mk` 的 arch / conffiles 处理与 `iperf3` 包是否存在。 |

## 六之二十五、1.1.23 变更记录（反向测速、重传统计、恢复迟滞、重启抑制）

依据 2026-12-13 整夜实测：丢包全程 0%、RTT 只多 18ms、速率 1.6~10.7 Mbps 大幅波动、6 次重启全无效、23:30 后自己回到 49 Mbps。

| 类型 | 内容 |
|---|---|
| 反向测速 | 劣化确认后额外跑一次 `iperf3 -R`，日志与状态页给出「上行 x / 下行 y」。上行慢下行快＝卡在本端上行（家宽晚高峰最常见）；两边都慢＝整条路径或隧道。可在「参数设置」关闭（`rev_check`）。 |
| 重传统计 | 从 iperf3 输出取各流 sender 行的 Retr 求和，进日志与状态页（`retr`）。**速率低 + 重传几百段 = 真在丢包；速率低但几乎不重传 = 被限速或对端发不出来** —— 这是 ping 8 个包看不见的那部分真相。注意列号不能写死：iperf3 的 `[  5]` 中间有空格会被 awk 拆开，而 `[SUM]` 不会，所以按「倒数第二列」取并排除 `[SUM]`。 |
| 恢复迟滞 | 重启后要高于**恢复线**才算真恢复：`max(阈值 × recover_pct%，基线 × 50%)`，默认 130% → 阈值 15、基线 45 时恢复线 22.5。旧版 15.20 Mbps 就宣布「成功恢复」，半小时后又塌；现在如实标 **弱恢复·仍低于基线** 并立即停止重启。 |
| 正常基线 | `/tmp/tunnel_watchdog.base` 保留最近 8 次正常速率，取中位数（`base`）。日志直接写「基线 45.00 / 恢复线 22.50」，一眼看出掉了多少。 |
| 重启抑制 | 连续 `suppress_after`（默认 2）轮「重启打满也没提升」→ 暂停重启 `suppress_minutes`（默认 120）分钟。抑制期间照常测速、照常记录，只是不动服务。任一轮恢复正常即自动解除。 |
| 窗口提前 | 免重启窗口默认开始时间 21:00 → **19:30**（实测 18:45 就开始抖）。只在值仍是旧默认 21:00 时迁移一次，自己调过的不动。 |
| 状态文件 | 新增 `rev` / `retr` / `base` / `mute` / `mute_end`，`state` 新增 `marginal`（弱恢复）。 |
| 界面 | 实时状态补 4 行：**下行速率 / TCP 重传 / 正常基线 / 重启抑制**；「当前参数」补一行**恢复线**（写明阈值×百分比）。参数设置补 4 项：恢复线百分比、劣化时反向测速、抑制连续轮数、抑制时长。 |
| 自检 | Shell 假环境 7 个场景：正常（`-t 8 -O 3 -P 4`、基线写入、重传 0）、慢速 9.5 + 重传 480 + 反向 44、抑制生效（零重启）、弱恢复 16.5（只重启 1 次即停）、连不上（零重启）、窗口迁移幂等、连续 2 轮无效自动抑制。Node 桩：15 行状态表、四行新数据、`marginal` 圆点、恢复线文案、4 个新控件与校验、`collect()` 带上新键、旧状态缺字段不崩。 |

## 六之二十四、1.1.22 变更记录（测速校准、连续劣化确认、夜间免重启）

| 类型 | 内容 |
|---|---|
| 测速校准 | iperf3 改为 `-t 8 -O 3 -P 4`：8 秒、跳过前 3 秒慢启动、4 条并发流。**3 秒单流在 TCP 隧道里测出来的 0~2 Mbps 多半是「测不准」**，不是链路真到 0。三项都可在「参数设置」改（`duration` / `omit` / `streams`）。 |
| 分开判定 | 新增 `-3`（超时）与 `-1`（连不上）区分：iperf3 报连接失败或超时时判「对端不可达」，**本轮只记录、不重启**；只有「连上了但慢 / RTT 超限」才进入修复流程。以前两者都记成 0 Mbps，对端关机的夜晚会被当成劣化，白重启 5 次。 |
| 连续确认 | 坏样本 10 秒后自动复测，连续 `engage`（默认 2）次仍不达标才认定劣化。单次抖动不再换来一分钟断流。 |
| 夜间免重启 | 新增 `quiet_start` / `quiet_end`（默认 21:00~23:30，可跨零点，填 `off` 关闭）：窗口内即使劣化也只测速记录，不动隧道服务；修复过程中进入窗口会立即收手。晚高峰重启基本救不回来，只会多断几次流。 |
| 观测 | 「实时状态」新增四行：**隧道丢包**（ping 8 包）、**连续劣化**（N / 上限）、**免重启窗口**（当前是否生效）、**熔断冷却**（倒计时）；「当前参数」补「测速方式」一行。状态 JSON 增加 `loss` / `bad` / `quiet` / `last_ok` / `fail_ts` 字段。 |
| 日志 | 每条结论都带依据：`劣化 1.76 Mbps RTT 41.2ms 丢包 25%（阈值 15 Mbps / 200ms）`、`第 2/2 次采样劣化：速率 …`、`免重启窗口 21:00-23:30：本轮劣化只记录`。出问题时一眼分清是线路、测速假象还是服务挂了。 |
| 迁移 | 老配置没有 `omit`/`streams`，且 `duration` 常年是 3 秒：**只在 `omit` 未配置且 `duration=3` 时**自动改为 8 秒 + 跳过 3 秒（守护进程启动时执行一次，uci-defaults 里也有一份），用户改过就不动。 |
| 兼容 | 老版本 iperf3 不认 `-O`/`-P` 时会自动退回 `-t N` 再测一次，不会误判成「连不上」；`duration - omit < 3` 时自动把 `omit` 归零，避免测出空结果。 |
| 自检 | Shell 假环境（uci/iperf3/ping 桩）六个场景：正常 OK（参数确为 `-t 8 -O 3 -P 4`）、慢速连续 2 次→重启恢复、窗口内→`quiet` 且服务零调用、`iperf3` 连不上→`unreachable` 且零重启、`duration=3/omit=3`→`-O 0`、省略 `omit`→默认 `-O 3`；另验证迁移幂等。Node 桩：11 行状态表、窗口/冷却/丢包/劣化文案、`quiet` 圆点、设置页 5 个新控件与 HH:MM / off 校验、`collect()` 带上新键。 |

## 六之二十三、1.1.21 变更记录（状态并入表格首行）

| 类型 | 内容 |
|---|---|
| 撤掉 | 1.1.20 的顶部状态条（细描边卡片）在部分主题下仍是一整条色块，视觉上还是重。本版**彻底移除横幅**，「链路状态」并入「实时状态」表的**第一行**：小圆点 + 状态文字，和守护进程、速率等数据排在同一张表里，一眼即读。 |
| 圆点 | 7px 实心圆 + 同色 16% 光圈：成功绿 / 警告琥珀 / 失败红 / 中性灰；仍只有「正在检测 / 正在修复」这类过程态才呼吸，稳定态不闪；守护进程未运行时一律不闪。 |
| 判断 | 「已停用」「守护进程未运行」「已启用但仍在待机」等提示语原样搬进该行，逻辑与 1.1.20 完全一致（渲染与轮询共用 `stateInfo()`）。 |
| 细节 | 轮询只换圆点类名与文字内容，不重写单元格 —— textContent 写在 td 上会把圆点一起清掉。 |
| 自检 | Node 桩：页面无 `tw-status` / `tw-banner` / `alert-message`；首行 = 链路状态 + 圆点文字；对端不可达→warning、检查中→notice+busy、未运行/已停用文案正确且不带 busy；Chrome 截图核对圆点与文字对齐、亮暗主题正常。 |

## 六之二十二、1.1.20 变更记录（顶部状态条改版）

| 类型 | 内容 |
|---|---|
| 换样式 | 顶部提示不再是 LuCI 的 `alert-message success`（整条满宽、饱和绿色的「木板砖」）。改成**贴内容宽度**的状态条：1px 细描边 + 左侧 3px 强调条 + 7px 圆点 + 600 字重状态文字；底色只用同色 **8% 透明叠加**，文字色一律继承主题 —— 亮色/暗色主题下都不刺眼，也不再占满整行。 |
| 加信息 | 右侧补一行「最近检测 hh:mm:ss」，用 1px 竖线与主文字隔开（就是表里那行数据，随 3 秒轮询同步）；没有时间数据时整块隐藏，不留空竖线。 |
| 动画 | 只有「正在检测 / 正在修复」这类**过程态**圆点才呼吸（1.8s）；「链路正常 / 待机」等稳定状态不闪，不制造新的视觉干扰。 |
| 配色 | 成功绿 / 警告琥珀 / 失败红 / 中性灰四色，全部以 `RGB 三元组 + 透明度` 表达，边框、底色、圆点同源，不再依赖主题的 `alert-message` 变量。 |
| 适配 | 窄屏（≤640px）隐藏时间小字，把宽度让给状态文字；长提示（如「守护进程未运行…」）自动折行，圆点始终贴第一行左侧，不会溢出屏幕。 |
| 实现 | 样式内联在视图里（`var CSS` + `<style>` 节点），改配色不用再动 Makefile 装 CSS 文件；因此仍然只改 `overview_v1_1_20.js` 一个文件。 |
| 自检 | Chrome 无头渲染（亮/暗、900px/500px、260px 三档）比对：卡片宽度贴合内容、长文本换行不溢出、圆点与首行对齐、时间小字隐匿正常；Node 桩验证 `tw-status success`（无 `alert-message`）、轮询切换 warning/notice 时圆点与文字节点不被 `textContent` 覆盖、`checking` 态带 `busy`。 |

---

## 六之二十七、1.1.25 变更记录（实时状态精简：默认 6 行 + 诊断折叠）

| 类型 | 内容 |
|---|---|
| 精简 | 1.1.22 / 1.1.23 往「实时状态」里一路加行，加到 15 行后日常查看信息过载。本版收敛为**默认 6 行**：链路状态、当前速率（上行 · 下行合并）、链路延迟 RTT、隧道丢包、检测时间（最近 + 下次合并）、判定说明。 |
| 折叠 | 其余 7 项诊断信息收进表格底部的「显示诊断信息（7 项）▾」：守护进程、TCP 重传、连续劣化、正常基线、免重启窗口、重启抑制、熔断冷却。点一下展开、再点收起；3 秒轮询只 `setText` 不重绘表格，展开状态不会被刷新弹回。 |
| 合并 | 「当前速率」一行写 `上行 48 Mbps · 下行 36.3 Mbps`；下行未测到（`rev_check=0` 或反向测速失败）时只显示「上行 x Mbps」，不留一个「—」；旧后端没有 `rev` 字段同样兜底。 |
| 合并 | 「最近检测时间」+「下次检测」并成「检测时间」一行：`2026-12-15 09:45:02 · 下次 10:15:02（约 3 分钟后）`。两个 span 各自更新，倒计时逻辑不变。 |
| 版本 | 1.1.24 → 1.1.25：Makefile / 后端 `VERSION` / 三个视图文件名 / `menu.d` 四个 path 四处对齐（视图改名的原因同前：`?v=` 取 LuCI 版本号，不改名浏览器会吃旧缓存）。 |
| 自检 | `node --check` / `sh -n` 通过；Node 桩验证：状态表 14 个 tr = 6 可见行 + 折叠开关行 + 7 隐藏行，折叠项顺序正确；`updateState` 刷新速率（含无下行/旧后端兜底）与窗口文案；`toggleAdv` 展开后 7 行可见、链接文字与 `aria-expanded` 同步、再点收回；Chrome 无头截图目检默认态与展开态。 |

---

## 六之二十八、1.1.26 变更记录（删「判定逻辑」、夜间保护加总开关）

| 类型 | 内容 |
|---|---|
| 删除 | 参数设置页底部的「判定逻辑」8 条说明整块移除（用户反馈：太长、平时用不到）。 |
| 总开关 | 「夜间保护（窗口 / 抑制）」新增两个复选框：**启用免重启窗口**、**启用重启抑制**。取消勾选后，对应输入框立即变灰；保存时分别写成后端已支持的关闭值 `quiet_start=off` / `quiet_end=off` 与 `suppress_after=0` / `suppress_minutes=0`，**不新增配置项、后端不动**。 |
| 回显 | 配置里已是 `off` / `0` 时，开关显示为未勾选、输入框灰掉并显示默认值（19:30 / 23:30 / 2 / 120）；重新勾上开关即可直接保存，不用重填。 |
| 同步 | 「放弃修改」按已保存配置恢复两个开关与灰显状态；「填入默认值」把两个开关都置为开启。 |
| 文案 | 4 个字段的说明去掉「填 off / 填 0 关闭」，改为指向各自的总开关。 |
| 版本 | 1.1.25 → 1.1.26：Makefile / 后端 `VERSION` / 三个视图文件名 / `menu.d` 四处 path 对齐。 |
| 自检 | `node --check`、`sh -n` 通过；Node 桩 6 个场景：默认开启、关窗口→`collect` 输出 off/off 且校验通过、关抑制→0/0、配置 off/0 回显为未勾选+灰显+默认值、重开→按默认值保存、放弃修改/填入默认值同步开关；Chrome 无头截图目检开/关两态。 |

---

## 六之二十九、1.1.27 变更记录（重启抑制独立状态，不再与免重启窗口共用文案）

| 类型 | 内容 |
|---|---|
| 后端 | 抑制分支不再写 `state=quiet`，改为 `state=muted`（`msg` 仍写「重启抑制中（剩余 N 分钟），劣化仅记录」）；`set_status` 的 `check_ts` 刷新列表加入 `muted`。免重启窗口的两处（劣化命中窗口、重启途中进入窗口）仍为 `quiet`。 |
| 前端 | 「实时状态」状态映射新增 `muted: ['重启抑制中·仅记录', 'warning']`。现在三种拦截一眼可分：`重启抑制中·仅记录`（抑制）/ `夜间劣化·未重启`（窗口）/ `已进入免重启窗口…`。 |
| 版本 | 1.1.26 → 1.1.27：Makefile / 后端 `VERSION` / 三个视图文件名 / `menu.d` 四处 path 对齐。 |
| 自检 | `sh -n`、`node --check` 通过；实跑 `set_status muted` 输出 `{"state":"muted",...,"check_ts":<已刷新>,"mute":0,...}`；Node 桩渲染 `state=muted`：圆点 warning 不呼吸、文字「重启抑制中·仅记录」、折叠区「重启抑制」倒计时文案正常，`state=quiet` 仍显示「夜间劣化·未重启」。 |

---

## 七、排错

| 现象 | 处理 |
|---|---|
| 菜单里没有「隧道守护」 | `ls /usr/share/luci/menu.d/` 确认 json 在；`/etc/init.d/rpcd restart`；强制刷新浏览器 |
| 页面打开报 Permission denied | ACL 未加载，`/etc/init.d/rpcd restart`；确认 `/usr/share/rpcd/acl.d/luci-app-tunnel-watchdog.json` 存在 |
| 保存提示 Permission denied | ACL 里没有 `/etc/config/tunnel_watchdog` 的 write 权限（1.1.7 起才有）。用新版 acl.d 覆盖后 `/etc/init.d/rpcd restart` |
| 检查更新报「无法访问 GitHub」 | 路由器出网被拦或缺少根证书。`apk add ca-bundle`（24.10 及更早为 `opkg install ca-bundle`）后重试；仍不行就在电脑上下载仓库，手工覆盖 `/usr/sbin/tunnel_watchdog_update` 与视图 JS |
| 更新后界面还是旧版 | 关掉再打开一次页面；仍旧则 `grep \"path\" /usr/share/luci/menu.d/luci-app-tunnel-watchdog.json` 看是否已指向新文件名 |
| 保存成功但参数没变 | `tail -3 /tmp/tunnel_watchdog.log` 看有没有「检测到配置变更」；没有就是 `/tmp/tunnel_watchdog.req` 写不进去 |
| 状态页一直「未运行」 | `uci get tunnel_watchdog.settings.enabled`；`logread -e tunnel-watchdog` |
| 勾了「启用守护」却一直「空闲待机」 | 1.1.13 及更早的已知缺陷（保存后的第一轮会被吞掉，最长等满一个周期）。升级到 1.1.14 即可；临时办法：点一次「重启守护」，或 `uci set tunnel_watchdog.settings.enabled=1; uci commit tunnel_watchdog; /etc/init.d/tunnel-watchdog restart` |
| 日志里「未安装 iperf3」 | `apk add iperf3`（24.10 及更早为 `opkg install iperf3`）；日志里的提示会按本机包管理器给出对应命令 |
| 日志里「对端不可达」 | 对端 iperf3 服务端没起，或 `peer_ip`/`port` 不对，或 EasyTier 隧道没通 |
| 反复重启 | 看 `threshold` 是否设太高、`ping_ip` 是否不回 ICMP |
