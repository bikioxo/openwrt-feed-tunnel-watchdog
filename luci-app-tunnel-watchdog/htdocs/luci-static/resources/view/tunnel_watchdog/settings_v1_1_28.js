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
var VER    = '1.1.28';                        // 本文件的版本（前端）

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
		key: 'duration', title: '单次测速时长（秒）', type: 'int', def: '8', min: 1, max: 60,
		desc: 'TCP 隧道里前几秒基本在慢启动，3 秒测出来的数字没有代表性（0~2 Mbps 很常见）。建议 8 秒。'
	},
	{
		key: 'omit', title: '跳过前 N 秒', type: 'int', def: '3', min: 0, max: 60,
		desc: 'iperf3 -O：开头这段不统计，跳过慢启动。必须比测速时长至少短 3 秒。'
	},
	{
		key: 'streams', title: '并发流数', type: 'int', def: '4', min: 1, max: 16,
		desc: 'iperf3 -P：单流在隧道里一丢包就整体塌陷，多条流能显著减轻这个现象。'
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
		key: 'engage', title: '连续劣化采样次数', type: 'int', def: '2', min: 1, max: 5,
		desc: '坏样本 10 秒后自动复测，连续这么多次才认定劣化并重启。单次抖动就重启，代价是每次断流一分钟。'
	},
	{
		key: 'max_attempts', title: '单轮最多重启次数', type: 'int', def: '4', min: 1, max: 20,
		desc: '连续重启该次数仍无法恢复则熔断，等下一轮再试。'
	},
	{
		key: 'recover_pct', title: '恢复线（阈值百分比）', type: 'int', def: '130', min: 100, max: 300,
		desc: '重启后要回到「阈值 × 这个百分比」才算真恢复，且不低于正常基线的一半。只在阈值线上来回（15.20 对阈值 15）会误判成功，半小时后必然又劣化。'
	},
	{
		key: 'cooldown', title: '熔断冷却时间（秒）', type: 'int', def: '300', min: 0, max: 86400,
		desc: '熔断后至少间隔这么久才再次尝试修复，防止无限重启。填 0 表示不冷却。'
	},
	{
		key: 'rev_check', title: '劣化时反向测速', type: 'bool', def: '1',
		desc: '劣化后额外测一次反方向（本端下载），日志里给出「上行 x / 下行 y」。上行慢下行快＝卡在本端上行；两边都慢＝整条路径。每次多花一个测速周期。'
	},
	{
		key: 'suppress_after', title: '重启抑制 · 连续无效轮数', type: 'int', def: '2', min: 0, max: 5,
		desc: '连续这么多轮「重启打满也没提升」就暂停重启。夜间外部拥塞重启无用，只会白断流。由上方「启用重启抑制」总开关控制。'
	},
	{
		key: 'suppress_minutes', title: '重启抑制 · 暂停时长（分钟）', type: 'int', def: '120', min: 0, max: 1440,
		desc: '抑制期间照常测速、照常记录，只是不动服务。'
	},
	{
		key: 'quiet_start', title: '免重启窗口 · 开始', type: 'time', def: '19:30', model: 'off',
		desc: '窗口内只测速记录、不重启（晚高峰重启基本救不回来）。默认 19:30 起：实测 18:45 就开始抖。由上方「启用免重启窗口」总开关控制。'
	},
	{
		key: 'quiet_end', title: '免重启窗口 · 结束', type: 'time', def: '23:30', model: 'off',
		desc: '可跨零点，例如 22:00 → 02:00。'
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

	// 1.1.26：夜间保护区块带两个总开关（窗口 / 抑制）。关闭时对应输入框变灰、
	// 保存时写成后端认的 off / 0；重新勾上则按输入框（或默认值）保存。
	renderNightSection: function() {
		var self = this;
		var qs = String(this.value('quiet_start', '19:30'));
		var qe = String(this.value('quiet_end', '23:30'));
		var qOn = (qs !== 'off' && qe !== 'off');
		var sOn = parseInt(this.value('suppress_after', '2'), 10) > 0
			&& parseInt(this.value('suppress_minutes', '120'), 10) > 0;

		function switchRow(id, title, desc, on) {
			var cb = el('input', { 'id': id, 'type': 'checkbox', 'class': 'cbi-input-checkbox' });
			cb.checked = !!on;
			return {
				cb: cb,
				node: el('div', { 'class': 'cbi-value' }, [
					el('label', { 'class': 'cbi-value-title', 'for': id }, title),
					el('div', { 'class': 'cbi-value-field' }, [
						cb,
						el('div', { 'class': 'cbi-value-description' }, desc)
					])
				])
			};
		}

		function fieldsOf(keys) {
			return FIELDS.filter(function(f) { return keys.indexOf(f.key) !== -1; })
				.map(function(f) { return self.renderField(f); });
		}

		var qSw = switchRow('tw_quiet_on', '启用免重启窗口',
			'关闭后，窗口时段内劣化也会照常重启隧道。默认开启：19:30 ~ 23:30 只测速记录、不重启。', qOn);
		var sSw = switchRow('tw_supp_on', '启用重启抑制',
			'关闭后，连续重启无提升也不会暂停重启。默认开启：连续 2 轮无效暂停 120 分钟，期间只测速记录。', sOn);

		this._nodes = this._nodes || {};
		this._nodes.tw_quiet_on = qSw.cb;
		this._nodes.tw_supp_on = sSw.cb;

		qSw.cb.addEventListener('change', function() {
			self.setNightDisabled([ 'quiet_start', 'quiet_end' ], !qSw.cb.checked);
		});
		sSw.cb.addEventListener('change', function() {
			self.setNightDisabled([ 'suppress_after', 'suppress_minutes' ], !sSw.cb.checked);
		});

		var rows = [ qSw.node ]
			.concat(fieldsOf([ 'quiet_start', 'quiet_end' ]))
			.concat([ sSw.node ])
			.concat(fieldsOf([ 'suppress_after', 'suppress_minutes' ]));

		this.setNightDisabled([ 'quiet_start', 'quiet_end' ], !qOn);
		this.setNightDisabled([ 'suppress_after', 'suppress_minutes' ], !sOn);

		return el('div', { 'class': 'cbi-section' }, [
			el('h3', {}, '夜间保护（窗口 / 抑制）'),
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
			this.renderSection('测速与探测', [ 'peer_ip', 'ping_ip', 'port', 'duration', 'omit', 'streams' ]),
			this.renderSection('劣化判定与修复', [ 'threshold', 'rtt_max', 'rtt_check', 'engage', 'settle', 'recover_pct', 'max_attempts', 'cooldown', 'rev_check', 'restart_dead_svc', 'easytier_init' ]),
			this.renderNightSection(),
			this.renderSection('日志', [ 'log_max_kb' ]),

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
