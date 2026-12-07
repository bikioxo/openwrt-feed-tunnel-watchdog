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
var VER    = '1.1.20';

// 状态条样式：内联在视图里，改配色不用再动 Makefile 去装 CSS 文件。
// 每个状态只给一个 RGB 三元组，底色/描边/圆点都是同一个颜色的不同透明度，
// 文字色一律继承主题 —— 亮色主题和暗色主题下都不会出现「一块绿板砖」。
var CSS = [
	// display:flex + width:fit-content：块级卡片，宽度贴着内容走；
	// 用 inline-flex 的话会变成行内元素，行高会在卡片下方多出一截空白。
	// 不能加 flex-wrap —— 文字一换行圆点会单独占一行浮在上面。
	'.tw-status{--tw-rgb:100,116,139;display:flex;width:fit-content;align-items:flex-start;' +
	'gap:.7em;max-width:100%;margin:.1em 0 1.5em;padding:.62em 1em .62em .82em;' +
	'border-radius:8px;border:1px solid rgba(var(--tw-rgb),.13);' +
	'border-left:3px solid rgba(var(--tw-rgb),.72);background:rgba(var(--tw-rgb),.08);' +
	'font-size:14px;font-weight:600;line-height:1.5;letter-spacing:.01em;' +
	'transition:background-color .3s ease,border-color .3s ease}',
	'.tw-status.success{--tw-rgb:34,197,94}',
	'.tw-status.warning{--tw-rgb:245,158,11}',
	'.tw-status.error{--tw-rgb:239,68,68}',
	'.tw-status.notice{--tw-rgb:100,116,139}',
	// 短状态保持「胶囊」宽度（贴内容），长提示才撑到整行：
	// 文字用 min-width:0 才能收缩换行；圆点 margin-top 对齐到首行中线，
	// 折行时圆点仍贴第一行，不会飘到两行中间。
	'.tw-status-text{min-width:0}',
	'.tw-status-dot{flex:0 0 auto;width:7px;height:7px;margin-top:.5em;border-radius:50%;' +
	'background:rgb(var(--tw-rgb));box-shadow:0 0 0 3px rgba(var(--tw-rgb),.16)}',
	'.tw-status-meta{flex:0 0 auto;align-self:flex-start;margin-top:.1em;padding-left:.7em;' +
	'border-left:1px solid rgba(var(--tw-rgb),.22);font-size:12px;font-weight:400;' +
	'opacity:.62;white-space:nowrap}',
	'.tw-status-meta:empty{display:none}',
	'.tw-status.busy .tw-status-dot{animation:tw-breathe 1.8s ease-in-out infinite}',
	'@keyframes tw-breathe{0%,100%{box-shadow:0 0 0 3px rgba(var(--tw-rgb),.16)}' +
	'50%{box-shadow:0 0 0 7px rgba(var(--tw-rgb),0)}}',
	// 手机上留位置给状态文字：时间在下面的表里也有，不必挤在这里
	'@media (max-width:640px){.tw-status-meta{display:none}}'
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

// 顶部提示条。渲染阶段和轮询刷新共用一份判断，避免两处逻辑走偏。
function bannerInfo(st, running, enabled) {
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

// 状态条右侧的小字：最近一次检测时间，没数据就不占位。
function metaText(ts) {
	var t = parseInt(ts, 10);

	if (!t || isNaN(t))
		return '';

	var s = fmtTime(t);

	return s === '—' ? '' : '最近检测 ' + s;
}

// ---------- 插件更新：过程写在页面上 ----------
var UPDLOG = [];

function updSay(msg) {
	UPDLOG.push('[' + new Date().toTimeString().slice(0, 8) + '] ' + msg);
	setText('tw-upd-log', UPDLOG.slice(-8).join('\n'));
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

		// 与「当前参数」同一套 table / th / td 结构。
		// 注意别给 td 加 display:flex —— 那会让它不再是表格单元格，
		// 整行宽度塌掉，按钮就跑到左边、跟上面几行的值对不齐了。
		function urow(label, id, content) {
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'th', 'width': '34%' }, label),
				E('td', { 'class': 'td', 'id': id }, content)
			]);
		}

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, '插件更新'),
			E('div', { 'class': 'cbi-section-node' }, [
				E('table', { 'class': 'table' }, [
					urow('本机版本', null, versionNode()),
					urow('GitHub 上最新', 'tw-upd-remote', '尚未检查'),
					urow('操作', null, E('span', { 'class': 'tw-btn-row' }, [ bCheck, ' ', bUpd ]))
				]),
				E('pre', {
					'id': 'tw-upd-log',
					'style': 'margin:0;padding:8px;min-height:1.4em;white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:12px;line-height:1.5;color:inherit;background:transparent;border:0;'
				}, '')
			])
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

		this._enabled = (en == null || en === '') ? true : (en === '1');

		function row(label, id, initial) {
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'th', 'width': '34%' }, label),
				E('td', { 'class': 'td', 'id': id }, initial == null ? '—' : initial)
			]);
		}

		var bi = bannerInfo(st, running, this._enabled);
		var banner = E('div', {
			'class': 'tw-status ' + bi.cls + (isBusy(st) ? ' busy' : ''),
			'id': 'tw-banner'
		}, [
			E('span', { 'class': 'tw-status-dot' }),
			E('span', { 'class': 'tw-status-text' }, bi.txt),
			E('span', { 'class': 'tw-status-meta' },
				metaText(st.check_ts != null ? st.check_ts : st.ts))
		]);

		var statusTable = E('table', { 'class': 'table' }, [
			row('守护进程', 'tw-run', running
				? (st.state === 'idle' ? '运行中（待机，已停用检测）' : '运行中（procd 托管）')
				: '未运行'),
			row('当前速率', 'tw-speed', numOrDash(st.speed, ' Mbps')),
			row('链路延迟 RTT', 'tw-rtt', numOrDash(st.rtt, ' ms', 9999)),
			row('最近检测时间', 'tw-time', fmtTime(st.check_ts != null ? st.check_ts : st.ts)),
			row('下次检测', 'tw-next', fmtNext(st.next, running)),
			row('判定说明', 'tw-msg', st.msg || '—')
		]);

		var cfgTable = E('table', { 'class': 'table' }, [
			row('对端测速地址', 'tw-peer', peer),
			row('延迟探测目标', 'tw-ping', ping),
			row('判定阈值', 'tw-th',
				'速率 < %s Mbps 或 RTT > %s ms 判定劣化，每 %s 秒检测'.format(thr, rtt, itv))
		]);

		var body = E('div', { 'class': 'cbi-map' }, [
			E('style', {}, CSS),
			E('h2', { 'name': 'content' }, 'EasyTier 隧道守护'),
			E('div', { 'class': 'cbi-map-descr' },
				'按周期测量隧道对端的 iperf3 速率与 RTT，劣化时自动重启 EasyTier 修复链路。'),

			banner,

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '实时状态'),
				E('div', { 'class': 'cbi-section-node' }, statusTable)
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '当前参数'),
				E('div', { 'class': 'cbi-section-node' }, cfgTable)
			]),

			self.renderUpdate(),

			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleEnable')
				}, '启用守护'),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'click': ui.createHandlerFn(this, 'handleCheck')
				}, '立即检测'),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleRestart')
				}, '重启守护')
			])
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
		this.paintBanner();

		setText('tw-speed', numOrDash(st.speed, ' Mbps'));
		setText('tw-rtt', numOrDash(st.rtt, ' ms', 9999));
		setText('tw-time', fmtTime(st.check_ts != null ? st.check_ts : st.ts));
		setText('tw-next', fmtNext(st.next, this._running === true));
		setText('tw-msg', st.msg || '—');
	},

	updateRuntime: function(running) {
		this._running = running;
		this.paintBanner();

		var idle = !!(this._state && this._state[0] === '空闲待机');

		setText('tw-run', running
			? (idle ? '运行中（待机，已停用检测）' : '运行中（procd 托管）')
			: '未运行');
		setText('tw-next', fmtNext(this._raw && this._raw.next, running));
	},

	paintBanner: function() {
		var b = document.getElementById('tw-banner');

		if (!b)
			return;

		var raw = this._raw || {};
		var bi = bannerInfo(raw, this._running === true, this._enabled);
		var txt = b.querySelector('.tw-status-text');
		var meta = b.querySelector('.tw-status-meta');

		b.className = 'tw-status ' + bi.cls + (isBusy(raw) ? ' busy' : '');

		if (txt)
			txt.textContent = bi.txt;

		if (meta)
			meta.textContent = metaText(raw.check_ts != null ? raw.check_ts : raw.ts);
	}
});
