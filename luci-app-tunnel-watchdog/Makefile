#
# luci-app-tunnel-watchdog - EasyTier 隧道守护 (LuCI 插件)
#
# 目录放置：<固件源码根>/package/luci-app-tunnel-watchdog
# 菜单：make menuconfig -> LuCI -> Applications -> luci-app-tunnel-watchdog
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-tunnel-watchdog
PKG_VERSION:=1.1.15
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_MAINTAINER:=Biki

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-tunnel-watchdog
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=EasyTier Tunnel Watchdog (速率/延迟看门狗)
  DEPENDS:=+luci-base +iperf3
  PKGARCH:=all
endef

define Package/luci-app-tunnel-watchdog/description
  EasyTier 隧道质量守护：周期用 iperf3 测速 + ping 测 RTT，
  劣化时自动重启 EasyTier 服务修复链路，并提供 LuCI 图形界面。
endef

define Package/luci-app-tunnel-watchdog/conffiles
/etc/config/tunnel_watchdog
endef

define Package/luci-app-tunnel-watchdog/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || /etc/init.d/tunnel-watchdog enable >/dev/null 2>&1
exit 0
endef

define Package/luci-app-tunnel-watchdog/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	/etc/init.d/tunnel-watchdog disable >/dev/null 2>&1
	/etc/init.d/tunnel-watchdog stop >/dev/null 2>&1
}
exit 0
endef

define Build/Compile
endef

define Package/luci-app-tunnel-watchdog/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) ./root/usr/sbin/tunnel_watchdog $(1)/usr/sbin/tunnel_watchdog
	$(INSTALL_BIN) ./root/usr/sbin/tunnel_watchdog_update $(1)/usr/sbin/tunnel_watchdog_update
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./root/etc/config/tunnel_watchdog $(1)/etc/config/tunnel_watchdog
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./root/etc/init.d/tunnel-watchdog $(1)/etc/init.d/tunnel-watchdog
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./root/etc/uci-defaults/90_luci-app-tunnel-watchdog $(1)/etc/uci-defaults/90_luci-app-tunnel-watchdog
	$(INSTALL_DIR) $(1)/etc/rc.d
	$(LN) ../init.d/tunnel-watchdog $(1)/etc/rc.d/S95tunnel-watchdog
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/tunnel_watchdog
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/tunnel_watchdog/overview_v1_1_13.js $(1)/www/luci-static/resources/view/tunnel_watchdog/overview_v1_1_13.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/tunnel_watchdog/settings_v1_1_13.js $(1)/www/luci-static/resources/view/tunnel_watchdog/settings_v1_1_13.js
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-tunnel-watchdog.json $(1)/usr/share/luci/menu.d/luci-app-tunnel-watchdog.json
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-tunnel-watchdog.json $(1)/usr/share/rpcd/acl.d/luci-app-tunnel-watchdog.json
endef

$(eval $(call BuildPackage,luci-app-tunnel-watchdog))
