'use strict';
'require view';
'require fs';
'require poll';
'require ui';

var SCRIPT = '/usr/sbin/tunnel_watchdog';
var LOGF   = '/tmp/tunnel_watchdog.log';

// 只留最近 200 行：日志在 /tmp，长了也只是白读。
function tail(text, lines) {
	var arr = (text || '').replace(/\s+$/, '').split('\n');
	if (arr.length > lines)
		arr = arr.slice(arr.length - lines);
	return arr.join('\n');
}

function setText(id, text) {
	var n = document.getElementById(id);
	if (n)
		n.textContent = text;
}

return view.extend({
	// 纯展示页：不生成框架底部栏
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	addFooter: function() {
		return E([]);
	},

	load: function() {
		return L.resolveDefault(fs.read(LOGF), '');
	},

	// 清空：后端截断日志文件，页面立刻显示占位（不弹顶部通知）
	handleClear: function() {
		L.resolveDefault(fs.exec(SCRIPT, [ 'clearlog' ]), null);
		setText('tw-log', '(日志已清空)');
		return Promise.resolve();
	},

	render: function(data) {
		var logtxt = data || '';

		var body = E('div', { 'class': 'cbi-map' }, [
			E('h2', { 'name': 'content' }, '隧道守护 · 运行日志'),

			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cbi-section-node' }, [
					E('pre', {
						'id': 'tw-log',
						'style': 'margin:0;padding:8px;max-height:40em;overflow:auto;white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:12px;line-height:1.6;'
					}, tail(logtxt, 200) || '(暂无日志)')
				])
			]),

			E('div', {
				'class': 'cbi-page-actions',
				'style': 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap'
			}, [
				E('span', { 'style': 'font-size:12px;opacity:.68' }, '日志位于 /tmp，重启路由器即清空；每 5 秒自动刷新。'),
				E('button', {
					'class': 'btn cbi-button cbi-button-reset',
					'click': ui.createHandlerFn(this, 'handleClear')
				}, '清空日志')
			])
		]);

		poll.add(function() {
			return L.resolveDefault(fs.read(LOGF), '').then(function(txt) {
				// 日志被别处清空时 txt 为空，仍要反映出来
				setText('tw-log', tail(txt, 200) || '(暂无日志)');
			});
		}, 5);

		return body;
	}
});
