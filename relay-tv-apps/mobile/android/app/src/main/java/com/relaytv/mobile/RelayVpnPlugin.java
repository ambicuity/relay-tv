package com.relaytv.mobile;

import android.content.Intent;
import android.content.pm.PackageManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * In-app VPN tunnel bridge behind `window.relayShell.vpn` (see shell/vpn.js): no UI, just
 * status/connect/disconnect. The tunnel itself lives in the official WireGuard app — Relay
 * starts and stops it through that app's automation intents (the same SET_TUNNEL_UP /
 * SET_TUNNEL_DOWN broadcasts with the tunnel name in the "tunnel" extra that Tasker and Home
 * Assistant use), so no VPN permission or tunnel cryptography ships in this app. The user
 * imports the Relay configuration into the WireGuard app once, as the tunnel below; the
 * Settings screens say so. State is last-commanded: the WireGuard app offers no query API.
 */
@CapacitorPlugin(name = "RelayVpn")
public class RelayVpnPlugin extends Plugin {
    private static final String WG_PACKAGE = "com.wireguard.android";
    private static final String ACTION_UP = "com.wireguard.android.action.SET_TUNNEL_UP";
    private static final String ACTION_DOWN = "com.wireguard.android.action.SET_TUNNEL_DOWN";
    private static final String EXTRA_TUNNEL = "tunnel";
    // The tunnel name the Relay configuration is imported as in the WireGuard app.
    static final String TUNNEL_NAME = "Relay TV";

    private boolean up = false;

    private boolean installed() {
        try {
            getContext().getPackageManager().getPackageInfo(WG_PACKAGE, 0);
            return true;
        } catch (PackageManager.NameNotFoundException absent) {
            return false;
        } catch (RuntimeException unexpected) {
            return false;
        }
    }

    private void sendTunnelCommand(String action) {
        Intent intent = new Intent(action);
        intent.setPackage(WG_PACKAGE);
        intent.putExtra(EXTRA_TUNNEL, TUNNEL_NAME);
        getContext().sendBroadcast(intent);
    }

    private JSObject snapshot() {
        JSObject result = new JSObject();
        result.put("backend", installed());
        result.put("up", up);
        result.put("tunnel", TUNNEL_NAME);
        return result;
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(snapshot());
    }

    @PluginMethod
    public void connect(PluginCall call) {
        if (!installed()) {
            call.reject("The WireGuard app is not installed. Install it, import the Relay configuration as the \"" + TUNNEL_NAME + "\" tunnel, then connect again.", "VPN_BACKEND_MISSING");
            return;
        }
        sendTunnelCommand(ACTION_UP);
        up = true;
        call.resolve(snapshot());
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        if (installed()) sendTunnelCommand(ACTION_DOWN);
        up = false;
        call.resolve(snapshot());
    }

    // The WireGuard app keeps its own copy of the tunnel configuration (imported once by the
    // user), so these only exist to satisfy the shared relayShell.vpn contract — no-ops.
    @PluginMethod
    public void importConfig(PluginCall call) {
        call.resolve();
    }

    @PluginMethod
    public void removeConfig(PluginCall call) {
        call.resolve();
    }
}
