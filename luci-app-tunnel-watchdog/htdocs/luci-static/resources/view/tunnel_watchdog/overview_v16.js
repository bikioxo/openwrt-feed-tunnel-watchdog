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
var VER    = '1.1.6';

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

	handleCheck: function() {
		return fs.exec(SCRIPT, [ 'trigger' ]).then(function(r) {
			ui.addNotification(null, E('p', {}, (r && r.stdout ? r.stdout.trim() : '已触发') + '，正在检测…'), 'info');
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, '触发失败：' + e), 'error');
		});
	},

	handleEnable: function() {
		return fs.exec(SCRIPT, [ 'enable' ]).then(function() {
			ui.addNotification(null, E('p', {},
				'已启用并启动守护，首轮检测会在「开机启动延迟」之后开始'), 'success');
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, '启用失败：' + e), 'error');
		});
	},

	// 重启要等旧守护退出，若它正在测速/等 settle，最长会阻塞一分钟。
	// 不回等这个 exec，按钮立刻解锁，完成后再刷新页面。
	handleRestart: function() {
		ui.addNotification(null, E('p', {}, '正在后台重启守护进程，完成后页面会自动刷新'), 'info');

		L.resolveDefault(fs.exec(INIT, [ 'restart' ]), null).then(function() {
			window.setTimeout(function() { location.reload(); }, 800);
		});

		return Promise.resolve();
	},

	handleClear: function() {
		return fs.exec(SCRIPT, [ 'clearlog' ]).then(function() {
			setText('tw-log', '(日志已清空)');
			ui.addNotification(null, E('p', {}, '日志已清空'), 'success');
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, '清空失败：' + e), 'error');
		});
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
			row('守护进程', 'tw-run', running ? '运行中（procd 托管）' : '未运行'),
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
			E('div', { 'class': 'cbi-map-descr' }, '按周期测量隧道对端的 iperf3 速率与 RTT，劣化时自动重启 EasyTier 修复链路。（插件 v' + VER + '）'),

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

		setText('tw-run', running ? '运行中（procd 托管）' : '未运行');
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
