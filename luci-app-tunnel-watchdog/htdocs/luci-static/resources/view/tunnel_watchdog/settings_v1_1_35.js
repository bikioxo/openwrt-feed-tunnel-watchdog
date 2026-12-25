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
var VER    = '1.1.35';                        // 本文件的版本（前端）

var FIELDS = [
	{
		key: 'enabled', title: '启用守护', type: 'bool', def: '1',
		desc: '关闭后保持待机，不测速、不重启。'
	},
	{
		key: 'interval', title: '检测周期（秒）', type: 'int', def: '1800', min: 10, max: 86400,
		desc: '两轮检测间隔，默认 1800（30 分钟）。'
	},
	{
		key: 'startup_delay', title: '开机延迟（秒）', type: 'int', def: '20', min: 0, max: 600,
		desc: '开机后等待网络就绪再开始首轮检测。'
	},
	{
		key: 'peer_ip', title: '对端 iperf3 地址', type: 'ip', def: '10.10.10.2',
		desc: '对端运行 iperf3 -s 的虚拟 IP。'
	},
	{
		key: 'ping_ip', title: '延迟探测目标', type: 'ip', def: '10.5.5.1',
		desc: '用于测量 RTT 的对端地址。'
	},
	{
		key: 'port', title: 'iperf3 端口', type: 'int', def: '5201', min: 1, max: 65535,
		desc: ''
	},
	{
		key: 'duration', title: '单次测速时长（秒）', type: 'int', def: '8', min: 1, max: 60,
		desc: '建议 8 秒，避免落入 TCP 慢启动区间。'
	},
	{
		key: 'omit', title: '跳过前 N 秒', type: 'int', def: '3', min: 0, max: 60,
		desc: 'iperf3 -O，需比测速时长至少短 3 秒。'
	},
	{
		key: 'streams', title: '并发流数', type: 'int', def: '4', min: 1, max: 16,
		desc: 'iperf3 -P 并发连接数。'
	},
	{
		key: 'threshold', title: '最低速率阈值（Mbps）', type: 'num', def: '15', min: 0, max: 100000,
		desc: '低于该值判定为劣化。'
	},
	{
		key: 'rtt_max', title: '最大延迟阈值（ms）', type: 'num', def: '200', min: 1, max: 60000,
		desc: '高于该值判定为劣化。'
	},
	{
		key: 'rtt_check', title: '参与 RTT 判定', type: 'bool', def: '1',
		desc: '关闭后仅按速率判定，忽略延迟。'
	},
	{
		key: 'settle', title: '重启后等待（秒）', type: 'int', def: '40', min: 0, max: 600,
		desc: '重启服务后等待建链再复测。'
	},
	{
		key: 'engage', title: '连续劣化采样次数', type: 'int', def: '2', min: 1, max: 5,
		desc: '间隔 10 秒复测，连续达标次数才动手。'
	},
	{
		key: 'max_attempts', title: '单轮最多重启次数', type: 'int', def: '4', min: 1, max: 20,
		desc: '达到上限后熔断，等待下轮检测。'
	},
	{
		key: 'recover_pct', title: '恢复线（阈值百分比）', type: 'int', def: '130', min: 100, max: 300,
		desc: '重启后需超过「阈值 × 百分比」且 ≥ 基线一半。'
	},
	{
		key: 'cooldown', title: '熔断冷却（秒）', type: 'int', def: '300', min: 0, max: 86400,
		desc: '熔断后的最小间隔，0 为不冷却。'
	},
	{
		key: 'rev_check', title: '劣化时反向测速', type: 'bool', def: '1',
		desc: '额外测下行，辅助区分上行瓶颈与整条路径劣化。'
	},
	{
		key: 'suppress_after', title: '抑制 · 连续无效轮数', type: 'int', def: '2', min: 0, max: 5,
		desc: '连续重启无提升达该轮数后暂停重启。'
	},
	{
		key: 'suppress_minutes', title: '抑制 · 暂停时长（分钟）', type: 'int', def: '120', min: 0, max: 1440,
		desc: '抑制期间仍正常测速并记录日志。'
	},
	{
		key: 'quiet_start', title: '免重启窗口 · 开始', type: 'time', def: '19:30', model: 'off',
		desc: '窗口内仅记录不重启（24 小时制）。'
	},
	{
		key: 'quiet_end', title: '免重启窗口 · 结束', type: 'time', def: '23:30', model: 'off',
		desc: '可跨零点，如 22:00 ~ 02:00。'
	},
	{
		key: 'restart_dead_svc', title: '本端服务停止时拉起', type: 'bool', def: '1',
		desc: '不可达时若本端服务已停则先重启它。'
	},
	{
		key: 'easytier_init', title: '隧道服务脚本', type: 'text', def: '/etc/init.d/easytier',
		desc: '劣化时重启的服务 init 脚本路径。'
	},
	{
		key: 'log_max_kb', title: '日志上限（KB）', type: 'int', def: '256', min: 8, max: 8192,
		desc: '超限后保留最近 300 行（存于 /tmp）。'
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
	if (n) {
		n.textContent = LOGLINES.slice(-10).join('\n');
		n.style.display = LOGLINES.length ? '' : 'none';
	}
}

function setText(id, text) {
	var n = document.getElementById(id);
	if (n)
		n.textContent = text;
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

		// 1.1.26：夜间保护总开关。关掉就把这 4 项写成后端认的「关闭值」：
		// 窗口 off / off，抑制 0 / 0（quiet_state 与 waste_add 都按这个判）。
		var nodes = this._nodes || {};

		if (nodes.tw_quiet_on && !nodes.tw_quiet_on.checked) {
			out.quiet_start = 'off';
			out.quiet_end = 'off';
		}

		if (nodes.tw_supp_on && !nodes.tw_supp_on.checked) {
			out.suppress_after = '0';
			out.suppress_minutes = '0';
		}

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

			if (f.type === 'time') {
				// 允许填 off 关闭窗口，其余必须是 HH:MM（24 小时制）
				if (s !== 'off' && !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(s))
					return '「%s」应为 HH:MM（如 21:00），或填 off 关闭'.format(f.title);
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
			var val = String(self.value(f.key, f.def));
			if (f.type === 'time' && val === 'off')
				val = f.def;
			if ((f.key === 'suppress_after' || f.key === 'suppress_minutes') && val === '0')
				val = f.def;
			if (f.type === 'bool')
				n.checked = (val === '1');
			else
				n.value = val;
		});

		this.applyNightSwitches(
			String(this.value('quiet_start', '19:30')) !== 'off' && String(this.value('quiet_end', '23:30')) !== 'off',
			parseInt(this.value('suppress_after', '2'), 10) > 0 && parseInt(this.value('suppress_minutes', '120'), 10) > 0);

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

		this.applyNightSwitches(true, true);

		ui.addNotification(null, E('p', {}, '已填入默认值，需点击「保存并应用」才会生效'), 'info');
	},

	// ================= 插件更新 =================
	// 两个按钮同样自己绑事件，不用 ui.createHandlerFn；
	// 检查 30 秒、更新 120 秒各有硬超时，按钮不会永久转圈。

	renderField: function(f) {
		var val = String(this.value(f.key, f.def));
		var id = 'tw_' + f.key;
		var input;

		// 1.1.26：总开关关掉时，配置里存的是 off / 0；输入框仍显示默认值（灰掉），
		// 用户重新打开开关即可直接保存，不用再手填一遍。
		if (f.type === 'time' && val === 'off')
			val = f.def;
		if ((f.key === 'suppress_after' || f.key === 'suppress_minutes') && val === '0')
			val = f.def;

		this._nodes = this._nodes || {};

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
				'style': (f.type === 'ip' || f.type === 'text') ? 'width:16em'
					: (f.type === 'time' ? 'width:6em' : 'width:8em')
			};

			if (f.type === 'int' || f.type === 'num')
				attrs['inputmode'] = 'numeric';

			input = el('input', attrs);
			input.value = val;
		}

		this._nodes[id] = input;

		return el('div', { 'class': 'cbi-value' }, [
			el('label', { 'class': 'cbi-value-title', 'for': id }, f.title),
			el('div', { 'class': 'cbi-value-field' }, [
				input,
				f.desc ? el('div', { 'class': 'cbi-value-description' }, f.desc) : ''
			])
		]);
	},

	// 1.1.26：夜间保护两个总开关的状态就是既有配置值的投影——
	// 窗口：quiet_start / quiet_end 任一为 off 即关；抑制：suppress_after / suppress_minutes 任一为 0 即关。
	// 不新增配置项，后端不用改（quiet_state / waste_add 早已按 off / 0 判关闭）。
	setNightDisabled: function(keys, dis) {
		var nodes = this._nodes || {};

		keys.forEach(function(k) {
			var n = nodes['tw_' + k];
			if (n)
				n.disabled = !!dis;
		});
	},

	applyNightSwitches: function(qOn, sOn) {
		var nodes = this._nodes || {};

		if (nodes.tw_quiet_on)
			nodes.tw_quiet_on.checked = !!qOn;
		if (nodes.tw_supp_on)
			nodes.tw_supp_on.checked = !!sOn;

		this.setNightDisabled([ 'quiet_start', 'quiet_end' ], !qOn);
		this.setNightDisabled([ 'suppress_after', 'suppress_minutes' ], !sOn);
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

	renderQuietRows: function() {
		var self = this;
		var qs = String(this.value('quiet_start', '19:30'));
		var qe = String(this.value('quiet_end', '23:30'));
		var qOn = (qs !== 'off' && qe !== 'off');

		var cb = el('input', { 'id': 'tw_quiet_on', 'type': 'checkbox', 'class': 'cbi-input-checkbox' });
		cb.checked = !!qOn;
		this._nodes = this._nodes || {};
		this._nodes.tw_quiet_on = cb;

		cb.addEventListener('change', function() {
			self.setNightDisabled([ 'quiet_start', 'quiet_end' ], !cb.checked);
		});

		var sw = el('div', { 'class': 'cbi-value' }, [
			el('label', { 'class': 'cbi-value-title', 'for': 'tw_quiet_on' }, '启用免重启窗口'),
			el('div', { 'class': 'cbi-value-field' }, [
				cb,
				el('div', { 'class': 'cbi-value-description' }, '窗口时段内仅测速记录、不重启隧道。')
			])
		]);

		var rows = [ sw ].concat(FIELDS.filter(function(f) {
			return f.key === 'quiet_start' || f.key === 'quiet_end';
		}).map(function(f) { return self.renderField(f); }));

		this.setNightDisabled([ 'quiet_start', 'quiet_end' ], !qOn);
		return rows;
	},

	renderSuppRows: function() {
		var self = this;
		var sOn = parseInt(this.value('suppress_after', '2'), 10) > 0
			&& parseInt(this.value('suppress_minutes', '120'), 10) > 0;

		var cb = el('input', { 'id': 'tw_supp_on', 'type': 'checkbox', 'class': 'cbi-input-checkbox' });
		cb.checked = !!sOn;
		this._nodes = this._nodes || {};
		this._nodes.tw_supp_on = cb;

		cb.addEventListener('change', function() {
			self.setNightDisabled([ 'suppress_after', 'suppress_minutes' ], !cb.checked);
		});

		var sw = el('div', { 'class': 'cbi-value' }, [
			el('label', { 'class': 'cbi-value-title', 'for': 'tw_supp_on' }, '启用重启抑制'),
			el('div', { 'class': 'cbi-value-field' }, [
				cb,
				el('div', { 'class': 'cbi-value-description' }, '连续重启无提升时暂停重启一段时间。')
			])
		]);

		var rows = [ sw ].concat(FIELDS.filter(function(f) {
			return f.key === 'suppress_after' || f.key === 'suppress_minutes';
		}).map(function(f) { return self.renderField(f); }));

		this.setNightDisabled([ 'suppress_after', 'suppress_minutes' ], !sOn);
		return rows;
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

		function pick(keys) {
			return FIELDS.filter(function(f) { return keys.indexOf(f.key) !== -1; })
				.map(function(f) { return self.renderField(f); });
		}

		var basicRows = pick([ 'enabled', 'peer_ip', 'ping_ip', 'interval', 'threshold', 'rtt_max', 'max_attempts' ])
			.concat(this.renderQuietRows());

		var advPanel = el('div', { 'id': 'tw-settings-adv', 'style': 'display:none;margin-top:8px' }, [
			this.renderSection('测速与启动调优', [ 'startup_delay', 'port', 'duration', 'omit', 'streams' ]),
			this.renderSection('判定与修复调优', [ 'rtt_check', 'engage', 'settle', 'recover_pct', 'cooldown', 'rev_check', 'restart_dead_svc', 'easytier_init' ]),
			el('div', { 'class': 'cbi-section' }, [
				el('h3', {}, '重启抑制与日志'),
				el('div', { 'class': 'cbi-section-node' },
					this.renderSuppRows().concat(pick([ 'log_max_kb' ])))
			])
		]);

		var advToggle = el('a', {
			'id': 'tw-settings-adv-toggle',
			'href': '#',
			'role': 'button',
			'aria-expanded': 'false',
			'style': 'display:inline-block;margin:6px 0 8px 4px;font-size:13px;color:inherit;opacity:.75;text-decoration:none;cursor:pointer'
		}, '显示高级参数（16 项）▾');

		advToggle.addEventListener('click', function(ev) {
			ev.preventDefault();
			var show = (advPanel.style.display === 'none');
			advPanel.style.display = show ? '' : 'none';
			advToggle.textContent = show ? '收起高级参数 ▴' : '显示高级参数（16 项）▾';
			advToggle.setAttribute('aria-expanded', show ? 'true' : 'false');
		});

		var body = el('div', { 'class': 'cbi-map' }, [
			el('h2', { 'name': 'content' }, [
				'隧道守护 · 参数设置 ',
				el('small', { 'style': 'font-size:13px;font-weight:400;opacity:.65;margin-left:8px' }, versionNode())
			]),

			this.value('enabled', '1') === '1' ? '' : el('div', {
				'class': 'alert-message warning',
				'style': 'margin:0 0 1em 0'
			}, '守护当前处于停用状态。勾选下方「启用守护」并保存，才会开始周期检测。'),

			el('div', { 'class': 'cbi-section' }, [
				el('h3', {}, '常用设置'),
				el('div', { 'class': 'cbi-section-node' }, basicRows)
			]),

			advToggle,
			advPanel,

			el('pre', {
				'id': 'tw-save-log',
				'style': 'display:none;margin:8px 0 0 0;padding:8px 10px;white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:12px;line-height:1.5;border-radius:6px;background:rgba(128,128,128,.06)'
			}),

			actions
		]);

		return body;
	}
});
