'use strict';
'require view';
'require fs';
'require poll';
'require ui';
'require uci';

var SCRIPT = '/usr/sbin/tunnel_watchdog';
var UPD    = '/usr/sbin/tunnel_watchdog_update';
var INIT   = '/etc/init.d/tunnel-watchdog';
var STATUS = '/tmp/tunnel_watchdog.status.json';
var VER    = '1.1.29';

// 状态圆点样式：内联在视图里，改配色不用再动 Makefile 去装 CSS 文件。
// 「链路状态」是「实时状态」表的第一行，圆点就放在单元格里；
// 每个状态只给一个 RGB 三元组，圆点与呼吸光圈都是同一个颜色的不同透明度。
var CSS = [
	'.tw-dot{--tw-rgb:100,116,139;display:inline-block;width:8px;height:8px;margin-right:.5em;' +
	'vertical-align:0;border-radius:50%;background:rgb(var(--tw-rgb));' +
	'box-shadow:0 0 0 3px rgba(var(--tw-rgb),.18)}',
	'.tw-dot.success{--tw-rgb:34,197,94}',
	'.tw-dot.warning{--tw-rgb:245,158,11}',
	'.tw-dot.error{--tw-rgb:239,68,68}',
	'.tw-dot.notice{--tw-rgb:100,116,139}',
	'.tw-dot.busy{animation:tw-breathe 1.8s ease-in-out infinite}',
	'@keyframes tw-breathe{0%,100%{box-shadow:0 0 0 3px rgba(var(--tw-rgb),.18)}' +
	'50%{box-shadow:0 0 0 7px rgba(var(--tw-rgb),0)}}',
	'.tw-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:0 0 12px 0}',
	'.tw-card{padding:14px 16px;border-radius:8px;border:1px solid rgba(128,128,128,.18);background:rgba(128,128,128,.03)}',
	'.tw-card-label{font-size:12px;opacity:.68;margin-bottom:6px}',
	'.tw-card-val{font-size:18px;font-weight:600;line-height:1.3;display:flex;align-items:center;flex-wrap:wrap;gap:4px}',
	'.tw-card-sub{font-size:12px;opacity:.68;margin-top:4px;min-height:1.2em}',
	'.tw-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-radius:8px;border:1px solid rgba(128,128,128,.18);background:rgba(128,128,128,.03);margin:0 0 12px 0}',
	'.tw-bar-meta{font-size:13px;line-height:1.6}',
	'.tw-bar-sub{font-size:12px;opacity:.68}',
	'.tw-bar-btns{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
	'.tw-toggles{display:flex;flex-wrap:wrap;gap:16px;align-items:center;margin:4px 0 8px 2px}',
	'.tw-toggles a{color:inherit;opacity:.75;font-size:13px;text-decoration:none;cursor:pointer}',
	'.tw-toggles a:hover{opacity:1;text-decoration:underline}',
	'.tw-kv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px 20px;padding:12px 16px;border-radius:8px;border:1px solid rgba(128,128,128,.16);background:rgba(128,128,128,.02);margin:0 0 12px 0}',
	'.tw-kv{display:flex;justify-content:space-between;gap:12px;font-size:13px;padding:3px 0;border-bottom:1px dashed rgba(128,128,128,.14)}',
	'.tw-kv-k{opacity:.68;white-space:nowrap}',
	'.tw-kv-v{text-align:right;font-weight:500;word-break:break-word}',
	'.tw-upd-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 16px;border-radius:8px;border:1px solid rgba(128,128,128,.16);background:rgba(128,128,128,.02);font-size:13px;margin-top:4px}',
	'.tw-upd-meta{display:flex;flex-wrap:wrap;gap:14px;align-items:center;opacity:.85}',
	'.tw-upd-log{margin:6px 0 0 0;padding:8px 10px;white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:12px;line-height:1.5;border-radius:6px;background:rgba(128,128,128,.06)}'
].join('\n');

var STATE = {
	ok:          [ '链路正常', 'success' ],
	recovered:   [ '已自动恢复', 'success' ],
	checking:    [ '正在检测…', 'notice' ],
	armed:       [ '已启用，等待下一轮', 'notice' ],
	fixing:      [ '正在自动修复', 'warning' ],
	unreachable: [ '对端不可达', 'warning' ],
	no_tool:     [ '缺少 iperf3', 'error' ],
	failed:      [ '修复失败（已熔断）', 'error' ],
	// 1.1.22：免重启窗口内查到劣化，只记录不动服务
	quiet:       [ '夜间劣化·未重启', 'warning' ],
	// 1.1.27：重启抑制单独一个状态，不再和窗口共用「夜间劣化」文案
	muted:       [ '重启抑制中·仅记录', 'warning' ],
	// 1.1.23：重启后过了阈值但没回到恢复线 —— 如实标「弱」，不假装恢复
	marginal:    [ '弱恢复·仍低于基线', 'warning' ],
	idle:        [ '空闲待机', 'notice' ],
	stopped:     [ '已停止', 'notice' ]
};

function parse(text) {
	try {
		return JSON.parse(text || '{}') || {};
	} catch (e) {
		return {};
	}
}

function setText(id, text) {
	var n = document.getElementById(id);
	if (n)
		n.textContent = text;
}

function two(n) {
	return (n < 10 ? '0' : '') + n;
}

function fmtTime(ts) {
	var t = parseInt(ts, 10);
	if (!t || isNaN(t))
		return '—';
	var d = new Date(t * 1000);
	if (isNaN(d.getTime()))
		return '—';
	return '%s-%s-%s %s:%s:%s'.format(
		d.getFullYear(), two(d.getMonth() + 1), two(d.getDate()),
		two(d.getHours()), two(d.getMinutes()), two(d.getSeconds()));
}

// 下次检测时间：后端等待期间每 30 秒刷新一次 next（epoch 秒）。
// 显示成「时刻（约 N 分钟后）」，界面每 3 秒轮询一次，倒计时自然在走。
function fmtNext(ts, running) {
	var t = parseInt(ts, 10);

	if (!t || isNaN(t) || !running)
		return '—';

	var now = Math.floor(Date.now() / 1000);
	var left = t - now;

	if (left <= 0)
		return '即将开始';

	var hm = fmtTime(t).split(' ')[1] || fmtTime(t);

	if (left < 60)
		return hm + '（' + left + ' 秒后）';

	return hm + '（约 ' + Math.ceil(left / 60) + ' 分钟后）';
}

function numOrDash(v, unit, dashAt) {
	if (v == null || v === '' || v === '-')
		return '—';
	var f = parseFloat(v);
	if (isNaN(f))
		return '—';
	if (dashAt != null && f >= dashAt)
		return '超时';
	return f.toFixed(f % 1 === 0 ? 0 : (f < 10 ? 2 : 1)) + (unit || '');
}

// 隧道丢包率：判断「链路真的坏」还是「只是拥塞」的关键数字
function fmtLoss(v) {
	if (v == null || v === '' || v === '-')
		return '—';
	var f = parseFloat(v);

	return isNaN(f) ? '—' : f + ' %';
}

// 1.1.25：上行/下行合并成一行，省掉一行独立标签。
// 下行是 -R 反向测速，没测到（未启用或失败）时只显示上行。
function fmtRate(up, dn) {
	var u = '上行 ' + numOrDash(up, ' Mbps');
	var d = numOrDash(dn, ' Mbps');

	return d === '—' ? u : u + ' · 下行 ' + d;
}

// 连续劣化采样次数 / 需要几次才动手
function fmtBad(bad, engage) {
	var b = parseInt(bad, 10);
	var e = parseInt(engage, 10);

	if (isNaN(b) || b < 0)
		b = 0;
	if (isNaN(e) || e <= 0)
		e = 2;

	return b + ' / ' + e + ' 次（连续 ' + e + ' 次才重启）';
}

// 免重启窗口：off/空 = 关闭；命中时后端会带上 quiet=1
function fmtQuiet(qs, qe, quiet) {
	if (!qs || qs === 'off' || !qe || qe === 'off')
		return '已关闭';

	return qs + ' ~ ' + qe + (quiet === '1' ? '（当前生效，只记录不重启）' : '');
}

// TCP 重传段数：iperf3 不给就显示「—」。数目大 = 真在丢包；
// 速率低但几乎不重传 = 被限速/对端发不出来，两种情况处置完全不同。
function fmtRetr(v) {
	if (v == null || v === '' || v === '-')
		return '—';

	var n = parseInt(v, 10);

	if (isNaN(n))
		return '—';

	return n + ' 段';
}

// 正常基线：最近 8 次正常采样的中位数，0 表示还没攒够样本
function fmtBase(v) {
	var f = parseFloat(v);

	if (v == null || v === '' || v === '-' || isNaN(f) || f <= 0)
		return '—';

	return numOrDash(v, ' Mbps');
}

// 重启抑制倒计时：连续多轮重启都没提升，先停手一段时间
function fmtMute(end, on) {
	var t = parseInt(end, 10);

	if (!on || !t || isNaN(t))
		return '—';

	var left = t - Math.floor(Date.now() / 1000);

	if (left <= 0)
		return '已到期';

	return '剩余约 ' + Math.ceil(left / 60) + ' 分钟（连续重启无提升，暂停重启）';
}

// 熔断冷却倒计时：fail_ts + cooldown，过期就显示「—」
function fmtCool(failTs, cooldown) {
	var f = parseInt(failTs, 10);
	var c = parseInt(cooldown, 10);

	if (!f || isNaN(f) || isNaN(c) || c <= 0)
		return '—';

	var left = (f + c) - Math.floor(Date.now() / 1000);

	if (left <= 0)
		return '已结束';

	if (left < 60)
		return '剩余 ' + left + ' 秒';

	return '剩余 ' + Math.floor(left / 60) + ' 分 ' + (left % 60) + ' 秒';
}

// 先用本文件的版本渲染，再读后端脚本顶部的 VERSION=（纯文本读取，不执行）。
// 一致就只显示一个号，不一致时把后端号一并写出——哪个文件没换到一眼可辨。
function versionNode() {
	var node = E('span', {}, '插件 v' + VER);

	L.resolveDefault(fs.read(SCRIPT), '').then(function(txt) {
		var m = /^VERSION=([0-9][0-9.]*)/m.exec(String(txt || ''));

		if (!m)
			return;

		node.textContent = (m[1] === VER)
			? '插件 v' + VER
			: '插件 v' + VER + ' · 后端 ' + m[1];

		node.setAttribute('title', '前端 ' + VER + ' / 后端 ' + m[1]);
	}).catch(function() {});

	return node;
}

// 「链路状态」该显示什么。渲染阶段和轮询刷新共用一份判断，避免两处逻辑走偏。
function stateInfo(st, running, enabled) {
	var info = STATE[st.state] || [ '等待首次检测', 'notice' ];

	if (!running)
		return {
			cls: 'warning',
			txt: (enabled === false)
				? '守护已停用（配置项 enabled=0），点「启用守护」开启'
				: '守护进程未运行，点「启用守护」或到「参数设置」检查后重试'
		};

	// 配置里已启用、后台却还在报「空闲待机」：说明进程没吃到新配置
	//（旧版本进程，或保存后没被重载）。给一句能直接动手的提示。
	if (enabled !== false && st.state === 'idle')
		return {
			cls: 'warning',
			txt: '已启用，但后台仍显示待机：点「重启守护」让配置立即生效'
		};

	return { cls: info[1], txt: info[0] };
}

// 只有「正在检测 / 正在修复」这类过程态才让圆点呼吸，
// 稳定状态一直闪会变成新的干扰。
function isBusy(st) {
	return !!(st && (st.state === 'checking' || st.state === 'fixing'));
}

// ---------- 插件更新：过程写在页面上 ----------
var UPDLOG = [];

function updSay(msg) {
	UPDLOG.push('[' + new Date().toTimeString().slice(0, 8) + '] ' + msg);
	var n = document.getElementById('tw-upd-log');
	if (n) {
		n.textContent = UPDLOG.slice(-8).join('\n');
		n.style.display = UPDLOG.length ? '' : 'none';
	}
}

// 给任意 Promise 加硬超时：RPC 不返回也不会把按钮永远卡在「转圈」状态。
function guard(p, ms) {
	return Promise.race([
		p.then(function(r) { return r || { code: 0 }; },
		       function(e) { return { code: -1, stderr: (e && e.message) || String(e) }; }),
		new Promise(function(resolve) {
			window.setTimeout(function() { resolve({ code: -2, stderr: '' }); }, ms);
		})
	]);
}

return view.extend({
	// 纯展示页：显式置 null 关闭框架自动生成的「保存/保存并应用/重置」底部栏
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	// 纯展示页，框架底部栏一律不生成（双保险，不怕 LuCI 版本差异）
	addFooter: function() {
		return E([]);
	},

	// 诊断信息 / 当前参数折叠切换，只切 display，不重建 DOM
	togglePanel: function(ev, panelId, linkId, showLabel, hideLabel) {
		if (ev && ev.preventDefault)
			ev.preventDefault();

		var p = document.getElementById(panelId);
		var a = document.getElementById(linkId);
		if (!p)
			return;

		var show = (p.style.display === 'none');
		p.style.display = show ? '' : 'none';
		if (a) {
			a.textContent = show ? hideLabel : showLabel;
			a.setAttribute('aria-expanded', show ? 'true' : 'false');
		}
	},

	toggleAdv: function(ev) {
		this.togglePanel(ev, 'tw-adv-panel', 'tw-adv-toggle', '诊断信息（7 项）▾', '收起诊断信息 ▴');
	},

	toggleCfg: function(ev) {
		this.togglePanel(ev, 'tw-cfg-panel', 'tw-cfg-toggle', '当前参数 ▾', '收起参数 ▴');
	},

	load: function() {
		return Promise.all([
			L.resolveDefault(uci.load('tunnel_watchdog'), null),
			L.resolveDefault(fs.read(STATUS), '{}'),
			L.resolveDefault(fs.exec(INIT, [ 'running' ]), { code: 1, stdout: '' })
		]);
	},

	// 以下按钮一律「发出即返回」：不让按钮等后台（后端可能在测速、等 settle，
	// 一次可达 60 秒，等它就会看到转圈）。结果靠 3/10 秒轮询自动反映到页面上。
	handleCheck: function() {
		L.resolveDefault(fs.exec(SCRIPT, [ 'trigger' ]), null);
		ui.addNotification(null, E('p', {},
			'已请求立即检测，几十秒后状态与日志会自动更新'), 'info');
		return Promise.resolve();
	},

	handleEnable: function() {
		L.resolveDefault(fs.exec(SCRIPT, [ 'enable' ]), null).then(function() {
			window.setTimeout(function() { location.reload(); }, 2000);
		});
		ui.addNotification(null, E('p', {},
			'已启用守护，约 2 秒后页面自动刷新'), 'success');
		return Promise.resolve();
	},

	handleRestart: function() {
		L.resolveDefault(fs.exec(INIT, [ 'restart' ]), null).then(function() {
			window.setTimeout(function() { location.reload(); }, 2500);
		});
		ui.addNotification(null, E('p', {},
			'已请求重启守护进程，完成后页面自动刷新（若正在测速，最长约 1 分钟）'), 'info');
		return Promise.resolve();
	},

	renderUpdate: function() {
		var self = this;
		var bCheck = E('button', {
			'type': 'button', 'class': 'btn cbi-button cbi-button-action'
		}, '检查更新');
		var bUpd = E('button', {
			'type': 'button', 'class': 'btn cbi-button cbi-button-apply'
		}, '立即更新');

		bUpd.disabled = true;
		bUpd.style.opacity = '0.5';

		bCheck.addEventListener('click', function(ev) {
			ev.preventDefault();
			self.doCheck(bCheck, bUpd);
		});

		bUpd.addEventListener('click', function(ev) {
			ev.preventDefault();
			self.doApply(bUpd, bCheck);
		});

		return E('div', {}, [
			E('div', { 'class': 'tw-upd-bar' }, [
				E('div', { 'class': 'tw-upd-meta' }, [
					E('span', {}, versionNode()),
					E('span', { 'style': 'opacity:.5' }, '·'),
					E('span', {}, [ 'GitHub 最新：', E('span', { 'id': 'tw-upd-remote' }, '尚未检查') ])
				]),
				E('div', { 'class': 'tw-bar-btns' }, [ bCheck, bUpd ])
			]),
			E('pre', {
				'id': 'tw-upd-log',
				'class': 'tw-upd-log',
				'style': 'display:none'
			}, '')
		]);
	},

	// 只查版本，不动任何文件
	doCheck: function(bCheck, bUpd) {
		UPDLOG.length = 0;
		bCheck.disabled = true;
		setText('tw-upd-remote', '检查中…');
		updSay('① 正在访问 GitHub（依次尝试 5 个镜像，最多 30 秒）…');

		guard(fs.exec(UPD, [ 'check' ]), 30000).then(function(r) {
			bCheck.disabled = false;

			if (r.code === -2) {
				updSay('! 30 秒无响应：路由器出网很慢或被拦截，可稍后重试');
				setText('tw-upd-remote', '检查超时');
				return;
			}

			var out = String(r.stdout || '').trim();
			var m = /\{[^\n]*\}/.exec(out);
			var j = null;

			try { j = m ? JSON.parse(m[0]) : null; } catch (e) { j = null; }

			if (!j || !j.ok) {
				var why = (j && j.error) || (String(r.stderr || '').trim()) || '返回内容无法解析';
				updSay('✗ ' + why);
				setText('tw-upd-remote', '检查失败');
				// 检查结果只写在本区块的日志里，不在页面顶部弹通知
				return;
			}

			setText('tw-upd-remote', 'v' + j.remote);

			if (j.newer) {
				updSay('② 发现新版本 v' + j.remote + '（本机 v' + j.local + '），可点「立即更新」');
				bUpd.disabled = false;
				bUpd.style.opacity = '';
			}
			else {
				updSay('② 已是最新（本机 v' + j.local + '）');
				bUpd.disabled = true;
				bUpd.style.opacity = '0.5';
			}
		});
	},

	// 下载并安装：由 /usr/sbin/tunnel_watchdog_update 完成，
	// 只覆盖程序文件，/etc/config 里的参数不动。
	//
	// 1.1.15：安装不能占着 RPC 跑（rpcd 有 20 秒上限），改后台执行。
	// 1.1.18：不再弹确认框；轮询 update 的 result 拿后台结论，版本号只作兜底。
	//         等满 1 分钟无论结果都刷新一次，不会卡在页面上。
	doApply: function(bUpd, bCheck) {
		var self = this;

		bUpd.disabled = true;
		bCheck.disabled = true;
		UPDLOG.length = 0;
		updSay('③ 提交后台安装任务…');

		L.resolveDefault(fs.read(SCRIPT), '').then(function(txt) {
			var m = /^VERSION=([0-9][0-9.]*)/m.exec(String(txt || ''));
			return m ? m[1] : '';
		}).then(function(before) {
			return guard(fs.exec(UPD, [ 'apply', '--bg' ]), 15000).then(function(r) {
				var out = String(r.stdout || '').trim();

				if (r.code === -2)
					throw new Error('提交超时：路由器响应很慢，可稍后重试');
				if (r.code !== 0 || out.indexOf('started') === -1)
					throw new Error((out || String(r.stderr || '').trim() || ('退出码 ' + r.code)).split('\n').pop());

				updSay('④ 后台开始下载安装，完成后页面会自动刷新…');
				return self.waitUpdate(before, 60, function(msg) {
					updSay('   ' + msg);
				});
			});
		}).then(function(v) {
			if (!v) {
				updSay('! 等待超时：安装可能仍在后台继续，2 秒后自动刷新确认');
				window.setTimeout(function() { location.reload(); }, 2000);
				return;
			}

			updSay('✔ 已更新到 v' + v + '，1.5 秒后刷新');
			window.setTimeout(function() { location.reload(); }, 1500);
		}).catch(function(e) {
			var m = (e && e.message) ? e.message : String(e);
			updSay('✗ ' + m);
			ui.addNotification(null, E('p', {},
				'更新未完成：' + m + '。可 SSH 执行 /usr/sbin/tunnel_watchdog_update apply 看完整输出'), 'error');
			bUpd.disabled = false;
			bCheck.disabled = false;
		});
	},

	// 轮询后台安装的结论（1.1.18 起 update 提供 result 子命令）：
	//   OK x.y.z updated → 成功；ERR 原因 → 失败；其他 → 当进度显示
	// 同时读后端 VERSION= 兜底：升级到 1.1.18 的那一次，设备上还是旧工具，
	// 没有 result 子命令，只能靠版本号判断。
	waitUpdate: function(before, secs, onTick) {
		var waited = 0;

		return new Promise(function(resolve, reject) {
			function again() {
				waited += 2;

				if (waited >= secs) {
					resolve(null);
					return;
				}

				window.setTimeout(tick, 2000);
			}

			function tick() {
				Promise.all([
					L.resolveDefault(fs.exec(UPD, [ 'result' ]), { code: 1, stdout: '' }),
					L.resolveDefault(fs.read(SCRIPT), '')
				]).then(function(r) {
					var out = String((r[0] && r[0].stdout) || '').trim();
					var m = /^VERSION=([0-9][0-9.]*)/m.exec(String(r[1] || ''));

					// 后端版本变了 = 新文件已经 mv 到位
					if (m && before && m[1] !== before) {
						resolve(m[1]);
						return;
					}

					var ok = /^OK\s+([0-9][0-9.]*)/.exec(out);
					if (ok) {
						resolve(ok[1]);
						return;
					}

					if (/^ERR\s+/.test(out)) {
						reject(new Error(out.replace(/^ERR\s*/, '')));
						return;
					}

					if (onTick && out && out !== 'NONE' && out.indexOf('用法') === -1)
						onTick(out);

					again();
				}).catch(again);
			}

			window.setTimeout(tick, 2000);
		});
	},

	render: function(data) {
		var self = this;
		var st = parse(data[1]);
		var running = !!(data[2] && data[2].code === 0);

		// 当前参数先算出来：这些值只在渲染时确定，必须直接写进单元格。
		// （渲染阶段 DOM 还没挂到页面上，setText() 会全部落空 → 表格永远显示「—」）
		var peer = uci.get('tunnel_watchdog', 'settings', 'peer_ip') || '10.10.10.2';
		var ping = uci.get('tunnel_watchdog', 'settings', 'ping_ip') || '10.5.5.1';
		var thr  = uci.get('tunnel_watchdog', 'settings', 'threshold') || '15';
		var rtt  = uci.get('tunnel_watchdog', 'settings', 'rtt_max') || '200';
		var itv  = uci.get('tunnel_watchdog', 'settings', 'interval') || '1800';
		var en   = uci.get('tunnel_watchdog', 'settings', 'enabled');
		var eng  = uci.get('tunnel_watchdog', 'settings', 'engage') || '2';
		var qs   = uci.get('tunnel_watchdog', 'settings', 'quiet_start') || '19:30';
		var qe   = uci.get('tunnel_watchdog', 'settings', 'quiet_end') || '23:30';
		var cool = uci.get('tunnel_watchdog', 'settings', 'cooldown') || '300';

		this._eng = eng;
		this._cool = cool;
		this._qs = qs;
		this._qe = qe;

		this._enabled = (en == null || en === '') ? true : (en === '1');

		function kv(label, id, initial) {
			return E('div', { 'class': 'tw-kv' }, [
				E('span', { 'class': 'tw-kv-k' }, label),
				E('span', { 'class': 'tw-kv-v', 'id': id }, initial == null ? '—' : initial)
			]);
		}

		function card(label, id, initial, subId, subInitial) {
			return E('div', { 'class': 'tw-card' }, [
				E('div', { 'class': 'tw-card-label' }, label),
				E('div', { 'class': 'tw-card-val', 'id': id }, initial == null ? '—' : initial),
				subId ? E('div', { 'class': 'tw-card-sub', 'id': subId }, subInitial || '') : ''
			]);
		}

		var bi = stateInfo(st, running, this._enabled);
		var stateCard = E('div', { 'class': 'tw-card' }, [
			E('div', { 'class': 'tw-card-label' }, '链路状态'),
			E('div', { 'class': 'tw-card-val', 'id': 'tw-state' }, [
				E('span', { 'class': 'tw-dot ' + bi.cls + (running && isBusy(st) ? ' busy' : '') }),
				E('span', { 'class': 'tw-state-text' }, bi.txt)
			])
		]);

		var revTxt = numOrDash(st.rev, ' Mbps');
		var kpiGrid = E('div', { 'class': 'tw-grid' }, [
			stateCard,
			card('当前速率（上行）', 'tw-speed', numOrDash(st.speed, ' Mbps'),
				'tw-speed-rev', revTxt === '—' ? '' : '最近下行 ' + revTxt),
			card('链路延迟 RTT', 'tw-rtt', numOrDash(st.rtt, ' ms', 9999)),
			card('隧道丢包', 'tw-loss', fmtLoss(st.loss))
		]);

		var infoBar = E('div', { 'class': 'tw-bar' }, [
			E('div', { 'class': 'tw-bar-meta' }, [
				E('div', { 'id': 'tw-msg' }, st.msg || '—'),
				E('div', { 'class': 'tw-bar-sub' }, [
					'最近检测 ',
					E('span', { 'id': 'tw-time' }, fmtTime(st.check_ts != null ? st.check_ts : st.ts)),
					' · 下次 ',
					E('span', { 'id': 'tw-next' }, fmtNext(st.next, running))
				])
			]),
			E('div', { 'class': 'tw-bar-btns' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleEnable')
				}, '启用守护'),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'click': ui.createHandlerFn(this, 'handleCheck')
				}, '立即检测'),
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleRestart')
				}, '重启守护')
			])
		]);

		var runText = running
			? (st.state === 'idle' ? '运行中（待机）' : '运行中（procd）')
			: '未运行';

		var advPanel = E('div', { 'id': 'tw-adv-panel', 'class': 'tw-kv-grid', 'style': 'display:none' }, [
			kv('守护进程', 'tw-run', runText),
			kv('TCP 重传', 'tw-retr', fmtRetr(st.retr)),
			kv('连续劣化', 'tw-bad', fmtBad(st.bad, eng)),
			kv('正常基线', 'tw-base', fmtBase(st.base)),
			kv('免重启窗口', 'tw-quiet', fmtQuiet(qs, qe, st.quiet)),
			kv('重启抑制', 'tw-mute', fmtMute(st.mute_end, st.mute)),
			kv('熔断冷却', 'tw-cool', fmtCool(st.fail_ts, cool))
		]);

		var omit = uci.get('tunnel_watchdog', 'settings', 'omit') || '3';
		var strm = uci.get('tunnel_watchdog', 'settings', 'streams') || '4';
		var durt = uci.get('tunnel_watchdog', 'settings', 'duration') || '8';
		var rpct = uci.get('tunnel_watchdog', 'settings', 'recover_pct') || '130';

		var cfgPanel = E('div', { 'id': 'tw-cfg-panel', 'class': 'tw-kv-grid', 'style': 'display:none' }, [
			kv('对端测速地址', 'tw-peer', peer),
			kv('延迟探测目标', 'tw-ping', ping),
			kv('判定阈值', 'tw-th', '速率 < %s Mbps 或 RTT > %s ms'.format(thr, rtt)),
			kv('检测间隔', 'tw-itv', '每 %s 秒'.format(itv)),
			kv('测速方式', 'tw-mode', '%s 秒 / 跳过 %s 秒 / %s 流'.format(durt, omit, strm)),
			kv('恢复线', 'tw-recover', '阈值 × ' + rpct + '% 且 ≥ 基线一半')
		]);

		var toggles = E('div', { 'class': 'tw-toggles' }, [
			E('a', {
				'id': 'tw-adv-toggle', 'href': '#', 'role': 'button', 'aria-expanded': 'false',
				'click': ui.createHandlerFn(this, 'toggleAdv')
			}, '诊断信息（7 项）▾'),
			E('a', {
				'id': 'tw-cfg-toggle', 'href': '#', 'role': 'button', 'aria-expanded': 'false',
				'click': ui.createHandlerFn(this, 'toggleCfg')
			}, '当前参数 ▾')
		]);

		var body = E('div', { 'class': 'cbi-map' }, [
			E('style', {}, CSS),
			E('h2', { 'name': 'content' }, 'EasyTier 隧道守护'),
			kpiGrid,
			infoBar,
			toggles,
			advPanel,
			cfgPanel,
			self.renderUpdate()
		]);

		this.updateDom(st, running);

		// 状态文件 3 秒刷一次；进程状态 10 秒刷一次。
		// 运行日志已独立成「运行日志」标签页，这里不再读日志文件。
		poll.add(function() {
			return L.resolveDefault(fs.read(STATUS), '{}').then(function(t) {
				self.updateState(parse(t));
			});
		}, 3);

		poll.add(function() {
			return L.resolveDefault(fs.exec(INIT, [ 'running' ]), { code: 1, stdout: '' })
				.then(function(r) {
					self.updateRuntime(!!(r && r.code === 0));
				});
		}, 10);

		return body;
	},

	updateDom: function(st, running) {
		this._running = running;
		this.updateState(st);
		this.updateRuntime(running);
	},

	updateState: function(st) {
		var info = STATE[st.state] || [ '等待首次检测', 'notice' ];

		this._state = info;
		this._raw = st;
		this.paintState();

		setText('tw-speed', numOrDash(st.speed, ' Mbps'));
		var revTxt = numOrDash(st.rev, ' Mbps');
		setText('tw-speed-rev', revTxt === '—' ? '' : '最近下行 ' + revTxt);
		setText('tw-rtt', numOrDash(st.rtt, ' ms', 9999));
		setText('tw-loss', fmtLoss(st.loss));
		setText('tw-retr', fmtRetr(st.retr));
		setText('tw-bad', fmtBad(st.bad, this._eng));
		setText('tw-base', fmtBase(st.base));
		setText('tw-mute', fmtMute(st.mute_end, st.mute));
		setText('tw-quiet', fmtQuiet(this._qs, this._qe, st.quiet));
		setText('tw-cool', fmtCool(st.fail_ts, this._cool));
		setText('tw-time', fmtTime(st.check_ts != null ? st.check_ts : st.ts));
		setText('tw-next', fmtNext(st.next, this._running === true));
		setText('tw-msg', st.msg || '—');
	},

	updateRuntime: function(running) {
		this._running = running;
		this.paintState();

		var idle = !!(this._state && this._state[0] === '空闲待机');

		setText('tw-run', running
			? (idle ? '运行中（待机，已停用检测）' : '运行中（procd 托管）')
			: '未运行');
		setText('tw-next', fmtNext(this._raw && this._raw.next, running));
	},

	paintState: function() {
		var td = document.getElementById('tw-state');

		if (!td)
			return;

		var raw = this._raw || {};
		var bi = stateInfo(raw, this._running === true, this._enabled);
		var dot = td.querySelector('.tw-dot');
		var txt = td.querySelector('.tw-state-text');

		// 只换圆点的类名和文字内容，不动单元格本身 ——
		// textContent 写在 td 上会把圆点一起清掉。
		if (dot)
			dot.className = 'tw-dot ' + bi.cls + (this._running === true && isBusy(raw) ? ' busy' : '');

		if (txt)
			txt.textContent = bi.txt;
	}
});
