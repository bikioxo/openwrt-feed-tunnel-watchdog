'use strict';
'require view';
'require fs';
'require poll';
'require ui';
'require uci';

var SCRIPT = '/usr/sbin/tunnel_watchdog';
var INIT   = '/etc/init.d/tunnel-watchdog';
var STATUS = '/tmp/tunnel_watchdog.status.json';
var LOGF   = '/tmp/tunnel_watchdog.log';
var VER    = '1.1.13';

var STATE = {
	ok:          [ '链路正常', 'success' ],
	recovered:   [ '已自动恢复', 'success' ],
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

function tail(text, lines) {
	var arr = (text || '').replace(/\s+$/, '').split('\n');
	if (arr.length > lines)
		arr = arr.slice(arr.length - lines);
	return arr.join('\n');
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
			L.resolveDefault(fs.exec(INIT, [ 'running' ]), { code: 1, stdout: '' }),
			L.resolveDefault(fs.read(LOGF), '')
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

	handleClear: function() {
		L.resolveDefault(fs.exec(SCRIPT, [ 'clearlog' ]), null);
		setText('tw-log', '(日志已清空)');
		ui.addNotification(null, E('p', {}, '日志已清空'), 'success');
		return Promise.resolve();
	},

	render: function(data) {
		var self = this;
		var st = parse(data[1]);
		var running = !!(data[2] && data[2].code === 0);
		var logtxt = data[3] || '';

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

		var info = STATE[st.state] || [ '等待首次检测', 'notice' ];
		var banner = E('div', {
			'class': 'alert-message ' + (running ? info[1] : 'warning'),
			'id': 'tw-banner'
		}, running ? info[0]
			: (this._enabled === false
				? '守护已停用（配置项 enabled=0），点「启用守护」开启'
				: '守护进程未运行，点「启用守护」或到「参数设置」检查后重试'));

		var statusTable = E('table', { 'class': 'table' }, [
			row('守护进程', 'tw-run', running
				? (st.state === 'idle' ? '运行中（待机，已停用检测）' : '运行中（procd 托管）')
				: '未运行'),
			row('当前速率', 'tw-speed', numOrDash(st.speed, ' Mbps')),
			row('链路延迟 RTT', 'tw-rtt', numOrDash(st.rtt, ' ms', 9999)),
			row('最近检测时间', 'tw-time', fmtTime(st.ts)),
			row('判定说明', 'tw-msg', st.msg || '—')
		]);

		var cfgTable = E('table', { 'class': 'table' }, [
			row('对端测速地址', 'tw-peer', peer),
			row('延迟探测目标', 'tw-ping', ping),
			row('判定阈值', 'tw-th',
				'速率 < %s Mbps 或 RTT > %s ms 判定劣化，每 %s 秒检测'.format(thr, rtt, itv))
		]);

		var body = E('div', { 'class': 'cbi-map' }, [
			E('h2', { 'name': 'content' }, 'EasyTier 隧道守护'),
			E('div', { 'class': 'cbi-map-descr' }, [
				'按周期测量隧道对端的 iperf3 速率与 RTT，劣化时自动重启 EasyTier 修复链路。（',
				versionNode(),
				'）'
			]),

			banner,

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '实时状态'),
				E('div', { 'class': 'cbi-section-node' }, statusTable)
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '当前参数'),
				E('div', { 'class': 'cbi-section-node' }, cfgTable)
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '运行日志'),
				E('div', { 'class': 'cbi-section-node' }, [
					E('pre', {
						'id': 'tw-log',
						'style': 'margin:0;padding:8px;max-height:22em;overflow:auto;white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:12px;line-height:1.5;'
					}, tail(logtxt, 200) || '(暂无日志)')
				])
			]),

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
				}, '重启守护'),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-reset',
					'click': ui.createHandlerFn(this, 'handleClear')
				}, '清空日志')
			])
		]);

		this.updateDom(st, running, logtxt);

		// 状态文件 3 秒刷一次；日志和进程状态 10 秒刷一次
		// （日志可能有上百 KB，每 3 秒读一次对路由器是无谓的 rpc 与流量开销）
		poll.add(function() {
			return L.resolveDefault(fs.read(STATUS), '{}').then(function(t) {
				self.updateState(parse(t));
			});
		}, 3);

		poll.add(function() {
			return Promise.all([
				L.resolveDefault(fs.exec(INIT, [ 'running' ]), { code: 1, stdout: '' }),
				L.resolveDefault(fs.read(LOGF), '')
			]).then(function(r) {
				self.updateRuntime(!!(r[0] && r[0].code === 0), r[1] || '');
			});
		}, 10);

		return body;
	},

	updateDom: function(st, running, logtxt) {
		this.updateState(st);
		this.updateRuntime(running, logtxt);
	},

	updateState: function(st) {
		var info = STATE[st.state] || [ '等待首次检测', 'notice' ];

		this._state = info;
		this.paintBanner();

		setText('tw-speed', numOrDash(st.speed, ' Mbps'));
		setText('tw-rtt', numOrDash(st.rtt, ' ms', 9999));
		setText('tw-time', fmtTime(st.ts));
		setText('tw-msg', st.msg || '—');
	},

	updateRuntime: function(running, logtxt) {
		this._running = running;
		this.paintBanner();

		var idle = !!(this._state && this._state[0] === '空闲待机');

		setText('tw-run', running
			? (idle ? '运行中（待机，已停用检测）' : '运行中（procd 托管）')
			: '未运行');
		setText('tw-log', tail(logtxt, 200) || '(暂无日志)');
	},

	paintBanner: function() {
		var b = document.getElementById('tw-banner');
		var info = this._state || [ '等待首次检测', 'notice' ];
		var running = this._running;

		if (!b)
			return;

		if (running) {
			b.className = 'alert-message ' + info[1];
			b.textContent = info[0];
			return;
		}

		b.className = 'alert-message warning';
		b.textContent = (this._enabled === false)
			? '守护已停用（配置项 enabled=0），点「启用守护」开启'
			: '守护进程未运行，点「启用守护」或到「参数设置」检查后重试';
	}
});
