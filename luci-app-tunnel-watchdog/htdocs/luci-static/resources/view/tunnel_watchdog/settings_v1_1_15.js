'use strict';
'require view';
'require fs';
'require ui';
'require uci';

var CONFIG = 'tunnel_watchdog';
var SECTION = 'settings';
var CFGF   = '/etc/config/tunnel_watchdog';   // 直接写这个文件
var REQ    = '/tmp/tunnel_watchdog.req';      // 通知守护进程重载参数
var SCRIPT = '/usr/sbin/tunnel_watchdog';     // 仅用于读版本号，不执行
var UPD    = '/usr/sbin/tunnel_watchdog_update';  // 检查/执行自更新
var VER    = '1.1.15';                        // 本文件的版本（前端）

var FIELDS = [
	{
		key: 'enabled', title: '启用守护', type: 'bool', def: '1',
		desc: '关闭后守护进程保持待机，不做任何测速与重启。'
	},
	{
		key: 'interval', title: '检测周期（秒）', type: 'int', def: '1800', min: 10, max: 86400,
		desc: '两轮检测之间的间隔。原脚本 cron 为每 30 分钟一次，即 1800 秒。单轮检测约需 10~60 秒。'
	},
	{
		key: 'startup_delay', title: '开机启动延迟（秒）', type: 'int', def: '20', min: 0, max: 600,
		desc: '开机后先等待网络与 EasyTier 就绪，再开始首轮检测。'
	},
	{
		key: 'peer_ip', title: '对端 iperf3 地址', type: 'ip', def: '10.10.10.2',
		desc: '隧道对端运行 iperf3 -s 的地址（EasyTier 虚拟网段）。'
	},
	{
		key: 'ping_ip', title: '延迟探测目标', type: 'ip', def: '10.5.5.1',
		desc: '用于测量 RTT 的地址，通常填对端的业务网关。'
	},
	{
		key: 'port', title: 'iperf3 端口', type: 'int', def: '5201', min: 1, max: 65535,
		desc: ''
	},
	{
		key: 'duration', title: '单次测速时长（秒）', type: 'int', def: '3', min: 1, max: 60,
		desc: '越长越准，越短越省流量。'
	},
	{
		key: 'threshold', title: '最低速率阈值（Mbps）', type: 'num', def: '15', min: 0, max: 100000,
		desc: '速率低于该值即判定链路劣化，触发自动重启修复。'
	},
	{
		key: 'rtt_max', title: '最大延迟阈值（ms）', type: 'num', def: '200', min: 1, max: 60000,
		desc: 'RTT 超过该值同样判定劣化。'
	},
	{
		key: 'rtt_check', title: '参与 RTT 判定', type: 'bool', def: '1',
		desc: '关闭后只看速率，忽略延迟。若对端不响应 ICMP 导致反复重启，可关闭此项。'
	},
	{
		key: 'settle', title: '重启后等待时间（秒）', type: 'int', def: '40', min: 0, max: 600,
		desc: '重启隧道服务后等待其重新建链，再复测。'
	},
	{
		key: 'max_attempts', title: '单轮最多重启次数', type: 'int', def: '4', min: 1, max: 20,
		desc: '连续重启该次数仍无法恢复则熔断，等下一轮再试。'
	},
	{
		key: 'cooldown', title: '熔断冷却时间（秒）', type: 'int', def: '300', min: 0, max: 86400,
		desc: '熔断后至少间隔这么久才再次尝试修复，防止无限重启。填 0 表示不冷却。'
	},
	{
		key: 'restart_dead_svc', title: '本端服务停止时自动拉起', type: 'bool', def: '1',
		desc: '测速不可达时，用 ubus 检查本端隧道服务是否还在运行；已停止则先重启它（对端真的关机时不会误动作）。'
	},
	{
		key: 'easytier_init', title: '隧道服务脚本', type: 'text', def: '/etc/init.d/easytier',
		desc: '劣化时被重启的服务脚本路径。'
	},
	{
		key: 'log_max_kb', title: '日志上限（KB）', type: 'int', def: '256', min: 8, max: 8192,
		desc: '超过后自动保留最近 300 行。日志位于 /tmp，重启即清空。'
	}
];

var IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;
var LOGLINES = [];

function el(tag, attrs, children) {
	return E(tag, attrs || {}, children || '');
}

// 页面上的版本号。先用本文件的版本渲染，再去读后端脚本顶部的 VERSION=：
// 两处一致就只显示一个号；不一致时把后端号也写出来（哪个文件没换到，一眼看出来）。
// 这样以后只改后端、不动前端时，界面显示的依然是真正在跑的那个版本。
function versionNode() {
	var node = el('span', {}, '插件 v' + VER);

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

// 保存过程逐步写到页面上，出问题截图即可定位（浏览器控制台不好取证）
function say(msg) {
	var n;
	LOGLINES.push('[' + new Date().toTimeString().slice(0, 8) + '] ' + msg);
	n = document.getElementById('tw-save-log');
	if (n)
		n.textContent = LOGLINES.slice(-10).join('\n');
}

function setText(id, text) {
	var n = document.getElementById(id);
	if (n)
		n.textContent = text;
}

// ---------- 插件更新：过程写在页面上 ----------
var UPDLOG = [];

function updSay(msg) {
	UPDLOG.push('[' + new Date().toTimeString().slice(0, 8) + '] ' + msg);
	setText('tw-upd-log', UPDLOG.slice(-8).join('\n'));
}

// 把表单值渲成一份完整的 /etc/config/tunnel_watchdog。
// 1.1.7 起保存就只做「把这份内容写到文件」——一次 file write，纯文件操作：
// 不碰 uci staging、不碰 ubus 的 config.change 广播、不 exec 任何脚本，
// 因此不存在任何「等后台服务响应」的环节，也就不可能卡住。
function buildConfig(v) {
	var out = [ "config settings 'settings'" ];

	FIELDS.forEach(function(f) {
		var s = String(v[f.key] == null ? f.def : v[f.key]);
		out.push("\toption " + f.key + " '" + s.replace(/'/g, "'\\''") + "'");
	});

	return out.join('\n') + '\n';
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
	// 本页自己做「保存并应用」，所以显式把框架底部栏关掉。
	// 否则 luci.js 只要发现视图上有 handleSave 就会再渲染一排按钮，
	// 而它那排的 handleSaveApply 会再走一次 ui.changes.apply()：
	// 本页已经 apply 过，第二次没有待应用项，请求永不返回 → 按钮一直转圈。
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	// 双保险：有些 LuCI 版本按 handle* 是否「存在」来判断（而不是看值），
	// 这里直接让框架的底部栏返回空片段，页面就只剩本视图自己画的那一排按钮。
	addFooter: function() {
		return E([]);
	},

	load: function() {
		return uci.load(CONFIG);
	},

	value: function(key, def) {
		var v = uci.get(CONFIG, SECTION, key);
		return (v == null || v === '') ? def : v;
	},

	collect: function() {
		var out = {};
		FIELDS.forEach(function(f) {
			var n = document.getElementById('tw_' + f.key);
			if (!n)
				return;
			if (f.type === 'bool')
				out[f.key] = n.checked ? '1' : '0';
			else
				out[f.key] = (n.value || '').trim();
		});
		return out;
	},

	validate: function(v) {
		for (var i = 0; i < FIELDS.length; i++) {
			var f = FIELDS[i];
			var s = v[f.key];

			if (f.type === 'bool')
				continue;

			if (s === '')
				return '「%s」不能为空'.format(f.title);

			if (f.type === 'ip') {
				if (!IPV4.test(s))
					return '「%s」不是合法的 IPv4 地址'.format(f.title);
				continue;
			}

			if (f.type === 'int' || f.type === 'num') {
				if (!/^\d+(\.\d+)?$/.test(s))
					return '「%s」必须为数字'.format(f.title);
				var n = parseFloat(s);
				if (f.min != null && n < f.min || f.max != null && n > f.max)
					return '「%s」应在 %s ~ %s 之间'.format(f.title, f.min, f.max);
				if (f.type === 'int' && !/^\d+$/.test(s))
					return '「%s」必须为整数'.format(f.title);
			}
		}
		return null;
	},

	// 1.1.8：不再使用 ui.createHandlerFn —— 它会给按钮加 spinning 并一直
	// 等处理函数返回的 promise 落定，任何一环不返回，按钮就永久转圈。
	// 这里自己绑 click：按钮 2 秒后无条件解锁，过程逐步写在页面上，
	// 卡在哪一步一眼就能看到，也方便截图定位。
	doSave: function(btn) {
		var done = false;
		var content, v, err;

		LOGLINES.length = 0;
		btn.disabled = true;

		function finish() {
			done = true;
			btn.disabled = false;
		}

		// 无条件兜底：即使 RPC 永不返回，按钮 2 秒后也解锁
		window.setTimeout(function() { btn.disabled = false; }, 2000);

		// 6 秒还没走完就说明某个 RPC 没回来，写进页面日志
		window.setTimeout(function() {
			if (!done)
				say('! 6 秒仍未返回 —— 卡在最后一步 RPC 上（见上一条）');
		}, 6000);

		try {
			v = this.collect();
			err = this.validate(v);

			if (err) {
				say('✗ 校验未通过：' + err);
				finish();
				ui.addNotification(null, E('p', {}, err), 'warning');
				return;
			}

			say('① 校验通过（' + Object.keys(v).length + ' 项）');

			content = buildConfig(v);
			say('② 写入 ' + CFGF + '（' + content.length + ' 字节）…');

			fs.write(CFGF, content).then(function() {
				say('③ 写入成功，回读校验…');
				return fs.read(CFGF);
			}).then(function(txt) {
				txt = String(txt || '');

				if (txt.indexOf('option enabled') === -1)
					throw new Error('回读内容不含 option enabled，ACL 可能不允许写 /etc/config');

				say('④ 回读 ' + txt.length + ' 字节，内容正确');

				return fs.write(REQ, String(Date.now()));
			}).then(function() {
				say('⑤ 已通知守护进程重载，1.2 秒后自动刷新');
				finish();
				ui.addNotification(null, E('p', {},
					'已保存。' + (v.enabled === '1'
						? '守护进程会在 10 秒内按新参数开始一轮检测'
						: '守护已停用，进程转入待机（不做测速）')), 'success');
				window.setTimeout(function() { location.reload(); }, 1200);
			}).catch(function(e) {
				var m = (e && e.name ? e.name + ': ' : '') + (e && e.message ? e.message : e);
				say('✗ 失败：' + m);
				finish();
				ui.addNotification(null, E('p', {}, '保存失败：' + m), 'error');
			});
		}
		catch (e) {
			say('✗ 异常：' + (e && e.message ? e.message : String(e)));
			finish();
		}
	},

	// 「放弃修改」= 回到 /etc/config 里已保存的值
	handleRevert: function() {
		var self = this;

		FIELDS.forEach(function(f) {
			var n = document.getElementById('tw_' + f.key);
			if (!n)
				return;
			var val = self.value(f.key, f.def);
			if (f.type === 'bool')
				n.checked = (val === '1');
			else
				n.value = val;
		});

		ui.addNotification(null, E('p', {}, '已恢复为已保存的值'), 'info');
	},

	handleDefaults: function() {
		FIELDS.forEach(function(f) {
			var n = document.getElementById('tw_' + f.key);
			if (!n)
				return;
			if (f.type === 'bool')
				n.checked = (f.def === '1');
			else
				n.value = f.def;
		});
		ui.addNotification(null, E('p', {}, '已填入默认值，需点击「保存并应用」才会生效'), 'info');
	},

	// ================= 插件更新 =================
	// 两个按钮同样自己绑事件，不用 ui.createHandlerFn；
	// 检查 30 秒、更新 120 秒各有硬超时，按钮不会永久转圈。
	renderUpdate: function() {
		var self = this;
		var bCheck = el('button', {
			'type': 'button', 'class': 'btn cbi-button cbi-button-action'
		}, '检查更新');
		var bUpd = el('button', {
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

		return el('div', { 'class': 'cbi-section' }, [
			el('h3', {}, '插件更新'),
			el('div', { 'class': 'cbi-section-node' }, [
				el('div', { 'class': 'cbi-value' }, [
					el('label', { 'class': 'cbi-value-title' }, '本机版本'),
					el('div', { 'class': 'cbi-value-field' }, versionNode())
				]),
				el('div', { 'class': 'cbi-value' }, [
					el('label', { 'class': 'cbi-value-title' }, 'GitHub 上最新'),
					el('div', { 'class': 'cbi-value-field', 'id': 'tw-upd-remote' }, '尚未检查')
				]),
				el('div', { 'class': 'cbi-value' }, [
					el('label', { 'class': 'cbi-value-title' }, '操作'),
					el('div', { 'class': 'cbi-value-field', 'style': 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
						[ bCheck, bUpd ])
				]),
				el('pre', {
					'id': 'tw-upd-log',
					'style': 'margin:0;padding:6px 8px;min-height:1.4em;white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:12px;line-height:1.5;color:inherit;background:transparent;border:0;'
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
				ui.addNotification(null, E('p', {}, '检查更新失败：' + why), 'error');
				return;
			}

			setText('tw-upd-remote', 'v' + j.remote);

			if (j.newer) {
				updSay('② 发现新版本 v' + j.remote + '（本机 v' + j.local + '），可点「立即更新」');
				bUpd.disabled = false;
				bUpd.style.opacity = '';
				ui.addNotification(null, E('p', {}, '发现新版本 v' + j.remote), 'success');
			}
			else {
				updSay('② 已是最新（本机 v' + j.local + '）');
				bUpd.disabled = true;
				bUpd.style.opacity = '0.5';
				ui.addNotification(null, E('p', {}, '已是最新版本 v' + j.local), 'info');
			}
		});
	},

	// 下载并安装：由 /usr/sbin/tunnel_watchdog_update 完成，
	// 只覆盖程序文件，/etc/config 里的参数不动。
	//
	// 1.1.15：安装不能占着 RPC 跑。LuCI 的 rpcd 调用有 20 秒上限，而一次完整
	// 安装要 20~60 秒 —— 以前同步执行，界面必然报 "request timeout"（其实文件
	// 已经装好了，纯属误报）。现在提交为后台任务，界面只负责轮询后端版本号：
	// 版本变了 = 装完了。
	doApply: function(bUpd, bCheck) {
		var self = this;
		var ok = window.confirm(
			'将从 GitHub 下载最新版并覆盖程序文件：\n' +
			'  视图 JS、/usr/sbin/tunnel_watchdog、/etc/init.d、菜单、ACL\n\n' +
			'不会改动 /etc/config/tunnel_watchdog（你的参数与开关保持原样）。\n' +
			'安装约 10~60 秒，期间页面会自动等待，完成后自动刷新。\n\n继续？');

		if (!ok)
			return;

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

				if (r.code === -2) {
					updSay('! 15 秒内没有提交成功：路由器响应很慢，可稍后重试');
					throw new Error('提交超时');
				}
				if (r.code !== 0 || out.indexOf('started') === -1) {
					throw new Error((out || String(r.stderr || '').trim() || ('退出码 ' + r.code)).split('\n').pop());
				}

				updSay('④ 后台开始下载安装，等待版本号变化（最多 3 分钟）…');
				return self.waitVersion(before, 180, function(n) {
					updSay('   …已等待 ' + n + ' 秒');
				});
			});
		}).then(function(v) {
			updSay('✔ 已更新到 v' + v + '，2 秒后刷新');
			ui.addNotification(null, E('p', {}, '更新完成：v' + v + '，页面即将刷新'), 'success');
			window.setTimeout(function() { location.reload(); }, 2000);
		}).catch(function(e) {
			var m = (e && e.message) ? e.message : String(e);
			updSay('✗ ' + m);
			ui.addNotification(null, E('p', {},
				'更新未完成：' + m + '。可 SSH 执行 /usr/sbin/tunnel_watchdog_update apply 看完整输出'), 'error');
			bUpd.disabled = false;
			bCheck.disabled = false;
		});
	},

	// 轮询后端脚本里的 VERSION=，等到它跟 before 不同（= 新文件已经 mv 到位）
	waitVersion: function(before, secs, onTick) {
		var waited = 0;

		return new Promise(function(resolve, reject) {
			function again() {
				waited += 3;
				if (waited >= secs) {
					reject(new Error('等待超时（可能网络很慢，稍后刷新页面看版本号）'));
					return;
				}
				if (onTick)
					onTick(waited);
				window.setTimeout(tick, 3000);
			}

			function tick() {
				fs.read(SCRIPT).then(function(txt) {
					var m = /^VERSION=([0-9][0-9.]*)/m.exec(String(txt || ''));

					if (m && m[1] !== before)
						resolve(m[1]);
					else
						again();
				}).catch(again);
			}

			window.setTimeout(tick, 3000);
		});
	},

	renderField: function(f) {
		var val = this.value(f.key, f.def);
		var id = 'tw_' + f.key;
		var input;

		if (f.type === 'bool') {
			input = el('input', {
				'id': id,
				'type': 'checkbox',
				'class': 'cbi-input-checkbox'
			});
			input.checked = (val === '1');
		}
		else {
			var attrs = {
				'id': id,
				'type': 'text',
				'class': 'cbi-input-text',
				'style': (f.type === 'ip' || f.type === 'text') ? 'width:16em' : 'width:8em'
			};

			if (f.type === 'int' || f.type === 'num')
				attrs['inputmode'] = 'numeric';

			input = el('input', attrs);
			input.value = val;
		}

		return el('div', { 'class': 'cbi-value' }, [
			el('label', { 'class': 'cbi-value-title', 'for': id }, f.title),
			el('div', { 'class': 'cbi-value-field' }, [
				input,
				f.desc ? el('div', { 'class': 'cbi-value-description' }, f.desc) : ''
			])
		]);
	},

	renderSection: function(title, keys) {
		var self = this;
		var rows = FIELDS.filter(function(f) {
			return keys.indexOf(f.key) !== -1;
		}).map(function(f) {
			return self.renderField(f);
		});

		return el('div', { 'class': 'cbi-section' }, [
			el('h3', {}, title),
			el('div', { 'class': 'cbi-section-node' }, rows)
		]);
	},

	// 自己画并自己绑事件：完全不经过 ui.createHandlerFn，
	// 因此不存在「框架等 promise 落定 → 按钮一直 spinning」这条路径。
	renderActions: function() {
		var self = this;
		var bSave = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-apply' }, '保存并应用');
		var bDef  = el('button', { 'type': 'button', 'class': 'btn cbi-button' }, '填入默认值');
		var bRst  = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-reset' }, '放弃修改');

		bSave.addEventListener('click', function(ev) {
			ev.preventDefault();
			self.doSave(bSave);
		});

		bDef.addEventListener('click', function(ev) {
			ev.preventDefault();
			self.handleDefaults();
		});

		bRst.addEventListener('click', function(ev) {
			ev.preventDefault();
			self.handleRevert();
		});

		return el('div', { 'class': 'cbi-page-actions' }, [ bSave, ' ', bDef, ' ', bRst ]);
	},

	render: function() {
		var self = this;
		var actions = this.renderActions();

		var body = el('div', { 'class': 'cbi-map' }, [
			el('h2', { 'name': 'content' }, '隧道守护 · 参数设置'),
			el('div', { 'class': 'cbi-map-descr' }, [
				'改完点「保存并应用」：直接写入 /etc/config 并通知守护进程重载，不重启进程、不断当前检测。（',
				versionNode(),
				'）'
			]),

			this.value('enabled', '1') === '1' ? '' : el('div', {
				'class': 'alert-message warning',
				'style': 'margin:0 0 1em 0'
			}, '守护当前处于停用状态。勾选下方「启用守护」并保存，才会开始周期检测。'),

			this.renderSection('运行控制', [ 'enabled', 'interval', 'startup_delay' ]),
			this.renderSection('测速与探测', [ 'peer_ip', 'ping_ip', 'port', 'duration' ]),
			this.renderSection('劣化判定与修复', [ 'threshold', 'rtt_max', 'rtt_check', 'settle', 'max_attempts', 'cooldown', 'restart_dead_svc', 'easytier_init' ]),
			this.renderSection('日志', [ 'log_max_kb' ]),

			this.renderUpdate(),

			el('div', { 'class': 'cbi-section' }, [
				el('h3', {}, '判定逻辑'),
				el('div', { 'class': 'cbi-section-node' }, [
					el('ul', { 'style': 'margin:0;padding-left:1.4em;line-height:1.8' }, [
						el('li', {}, '每轮测速一次；低于阈值才复测取较优值（正常时省一半流量），再测一次 RTT。'),
						el('li', {}, '速率或 RTT 任一越界即判定劣化。'),
						el('li', {}, '劣化后重启隧道服务并在等待时间结束后复测，最多连续重启设定次数。'),
						el('li', {}, '全部失败则本轮熔断，下一轮检测周期再试，不会无限重启。'),
						el('li', {}, '对端不可达时先查本端服务：已停止则重启它，本端正常才跳过本轮。')
					])
				])
			]),

			// 保存过程日志（1.1.8 起）——卡在哪一步一目了然
			el('pre', {
				'id': 'tw-save-log',
				'style': 'margin:0;padding:6px 8px;min-height:1.4em;white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:12px;line-height:1.5;color:inherit;background:transparent;border:0;'
			}),

			actions
		]);

		return body;
	}
});
