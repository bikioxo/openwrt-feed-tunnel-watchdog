# openwrt-feed-tunnel-watchdog

ImmortalWrt / OpenWrt 自定义 feed，目前只有一个包：

| 包名 | 说明 |
|---|---|
| `luci-app-tunnel-watchdog` | EasyTier 隧道守护：iperf3 测速 + ping 测 RTT，劣化时自动重启 EasyTier 修复链路，带 LuCI 图形界面 |

详细功能、参数含义、排错见 [luci-app-tunnel-watchdog/README.md](luci-app-tunnel-watchdog/README.md)。

目录结构（feed 要求包必须在一级子目录里，根目录的 Makefile 不会被扫描）：

```
.
├── luci-app-tunnel-watchdog/
│   ├── Makefile
│   ├── htdocs/…          LuCI 前端（overview.js / settings.js）
│   └── root/…            守护脚本、UCI 配置、procd 服务、菜单、ACL
├── LICENSE
└── README.md
```

---

## 一、加进 feeds.conf

在 OpenWrt / ImmortalWrt 源码根的 `feeds.conf`（或 `feeds.conf.default`）末尾追加一行：

```
src-git tunnelwatchdog https://github.com/bikioxo/openwrt-feed-tunnel-watchdog.git
```

> 只想固定某个版本，可以带分支或 commit：`… .git;main` 或 `… .git^<commit>`。

然后：

```bash
./scripts/feeds update -a
./scripts/feeds install -a
```

`update -a` 会把本 feed 克隆到 `feeds/tunnelwatchdog/`，`install -a` 会把包软链进 `package/feeds/tunnelwatchdog/`。

只想动这一个 feed 的话（更快，也不牵连其它 feed）：

```bash
./scripts/feeds update tunnelwatchdog
./scripts/feeds install -a -p tunnelwatchdog
```

## 二、编译进固件

```bash
make menuconfig
```

路径：`LuCI → 3. Applications → luci-app-tunnel-watchdog`，按 **`*`**（编进固件，不要 `M`），`iperf3` 会自动选上。

```bash
make -j$(nproc) V=s
```

刷机后：`服务 → 隧道守护`，配置在 `/etc/config/tunnel_watchdog`，开机自启。

## 三、以后改了代码怎么更新

两条路，按需要选：

**A. 只更新路由器（1.1.13 起，不用重编）** —— LuCI 里「服务 → 隧道守护 → 参数设置 → 插件更新」，
先点「检查更新」再点「立即更新」。它从本仓库的 `main` 分支取文件，覆盖程序文件但不碰
`/etc/config/tunnel_watchdog`，几秒后自动刷新。适合只想让设备用上新版的情况。

**B. 让固件自带（重编）** —— 推送新提交后，在固件源码根执行：

```bash
./scripts/feeds update -a      # 相当于 git pull --ff-only
./scripts/feeds install -a     # 重建 package/feeds 软链
make menuconfig                # .config 一般会保留已选项，确认一下即可
make -j$(nproc)
```

两个常见坑：

- `feeds update` 用的是 `git pull --ff-only`。如果历史上做过 force push / rebase，会拉不动，此时用 `./scripts/feeds update -f tunnelwatchdog` 强制重置，或直接 `rm -rf feeds/tunnelwatchdog` 再 update。
- 别同时把包放在 `package/luci-app-tunnel-watchdog`，同名包会打架。用 feed 就删掉那份本地副本。

## 四、直接改 feed 里的源码

`feeds/tunnelwatchdog/` 就是完整的 git 仓库，改完可以直接在里面提交推送：

```bash
cd feeds/tunnelwatchdog
git add -A && git commit -m "tweak: xxx"
git push
cd ../..            # 回到固件源码根
./scripts/feeds update tunnelwatchdog && ./scripts/feeds install -a -p tunnelwatchdog
```

## 五、不想走 GitHub 时

本地开发可用软链，改完立刻生效、不用 push：

```
src-link tunnelwatchdog /绝对路径/openwrt-feed-tunnel-watchdog
```

`./scripts/feeds update -a` 对 `src-link` 只做链接重建，不涉及 git。

---

## License

MIT，见 [LICENSE](LICENSE)。
