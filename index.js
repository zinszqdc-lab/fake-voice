(function () {
  "use strict";

  // Fake Mute & Deafen — plugin no formato Vendetta (Kettu, Revenge Classic, Bunny).
  // Os outros veem você mutado ou sem som, mas seu microfone e seu fone continuam ligados.
  // Como funciona: só a atualização de estado de voz que vai para o servidor do Discord
  // (opcode 4) é alterada. O áudio do seu aparelho não é tocado.

  var metro = vendetta.metro;
  var patcher = vendetta.patcher;
  var React = metro.common.React;
  var RN = metro.common.ReactNative;
  var View = RN.View;
  var Text = RN.Text;
  var Switch = RN.Switch;
  var ScrollView = RN.ScrollView;
  var h = React.createElement;

  var storage = vendetta.plugin.storage;
  if (storage.enabled === undefined) storage.enabled = true;
  if (storage.fakeMute === undefined) storage.fakeMute = false;
  if (storage.fakeDeafen === undefined) storage.fakeDeafen = false;

  var unpatches = [];
  var socketRef = null;
  var lastReal = null; // último estado de voz real que o Discord tentou enviar
  var retryTimer = null;
  var retries = 0;

  function safe(fn, fallback) {
    try {
      var v = fn();
      return v === undefined ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function store(name) {
    return safe(function () { return metro.findByStoreName(name); }, null);
  }

  function toast(msg) {
    safe(function () { vendetta.ui.toasts.showToast(msg); });
  }

  function getSocket() {
    var gateway = store("GatewayConnectionStore");
    var s = safe(function () { return gateway.getSocket(); }, null);
    if (s) return s;
    var mod = safe(function () { return metro.findByProps("getSocket"); }, null);
    return safe(function () { return mod.getSocket(); }, null);
  }

  // Objeto da cadeia de protótipos que tem o método (para o patch valer mesmo se o socket for recriado)
  function owner(obj, key) {
    var o = obj;
    while (o && o !== Object.prototype) {
      if (Object.prototype.hasOwnProperty.call(o, key)) return o;
      o = Object.getPrototypeOf(o);
    }
    return null;
  }

  function fakeFlags() {
    if (!storage.enabled) return { mute: false, deaf: false };
    var deaf = !!storage.fakeDeafen;
    // Sem som no Discord sempre vai junto com mutado
    return { mute: deaf || !!storage.fakeMute, deaf: deaf };
  }

  function transform(state) {
    var f = fakeFlags();
    var out = {};
    for (var k in state) out[k] = state[k];
    if (f.mute) out.selfMute = true;
    if (f.deaf) out.selfDeaf = true;
    return out;
  }

  function voiceChannelId() {
    var sel = store("SelectedChannelStore");
    return safe(function () { return sel.getVoiceChannelId(); }, undefined);
  }

  function inCall() {
    var id = voiceChannelId();
    if (id !== undefined) return !!id;
    return !!(lastReal && lastReal.channelId);
  }

  function patchSocket() {
    var s = getSocket();
    if (!s) return false;
    var target = owner(s, "voiceStateUpdate");
    if (!target || typeof target.voiceStateUpdate !== "function") return false;
    socketRef = s;
    unpatches.push(
      patcher.before("voiceStateUpdate", target, function (args) {
        var state = args[0];
        if (!state || typeof state !== "object") return;
        var copy = {};
        for (var k in state) copy[k] = state[k];
        lastReal = copy;
        var rest = Array.prototype.slice.call(args, 1);
        return [transform(state)].concat(rest);
      })
    );
    return true;
  }

  // Faz o Discord mandar o estado de voz de novo para o novo modo valer na hora
  function resend() {
    var s = socketRef || getSocket();
    if (!s || !inCall()) return "fora";

    var current = voiceChannelId();
    if (lastReal && lastReal.channelId && (current === undefined || current === lastReal.channelId)) {
      var again = {};
      for (var k in lastReal) again[k] = lastReal[k];
      s.voiceStateUpdate(again); // passa pelo patch
      return "ok";
    }

    // Ainda não vimos nenhum envio nesta call (plugin ligado no meio da call):
    // liga e desliga o mudo (ou o fone) real rapidinho para o Discord mandar o estado completo.
    var audio = safe(function () { return metro.findByProps("toggleSelfMute", "toggleSelfDeaf"); }, null);
    if (!audio) return "manual";
    var media = store("MediaEngineStore");
    var deafNow = safe(function () { return media.isSelfDeaf(); }, false);
    var toggle = deafNow ? audio.toggleSelfDeaf : audio.toggleSelfMute;
    safe(function () { toggle.call(audio); });
    setTimeout(function () { safe(function () { toggle.call(audio); }); }, 250);
    return "ok";
  }

  function apply(label) {
    var r = resend();
    if (r === "manual") toast(label + " — aperte o mudo uma vez para aplicar");
    else toast(label);
  }

  function statusText() {
    var f = fakeFlags();
    var what = f.deaf ? "sem som e mutado" : f.mute ? "mutado" : "normal";
    return "Os outros te veem: " + what;
  }

  function command(name, description, key, labelOn, labelOff) {
    return vendetta.commands.registerCommand({
      name: name,
      displayName: name,
      description: description,
      displayDescription: description,
      options: [],
      applicationId: "-1",
      inputType: 1,
      type: 1,
      execute: function () {
        var next = !storage[key];
        storage[key] = next;
        if (next) storage.enabled = true;
        apply((next ? labelOn : labelOff) + " · " + statusText());
      },
    });
  }

  // ---------- Tela de ajustes ----------

  function palette() {
    var theme = safe(function () { return store("ThemeStore").theme; }, "dark");
    var light = theme === "light";
    return {
      header: light ? "#060607" : "#f2f3f5",
      title: light ? "#060607" : "#f2f3f5",
      sub: light ? "#4e5058" : "#b5bac1",
      line: light ? "#d4d7dc" : "#3f4147",
      on: "#23a55a",
    };
  }

  function Row(props) {
    var c = props.c;
    return h(
      View,
      {
        style: {
          flexDirection: "row",
          alignItems: "center",
          paddingVertical: 14,
          paddingRight: 16,
          paddingLeft: props.indent ? 14 : 16,
          marginLeft: props.indent ? 18 : 0,
          borderLeftWidth: props.indent ? 2 : 0,
          borderLeftColor: c.line,
          borderBottomWidth: 1,
          borderBottomColor: c.line,
          opacity: props.disabled ? 0.45 : 1,
        },
      },
      h(
        View,
        { style: { flex: 1, paddingRight: 12 } },
        h(Text, { style: { color: c.title, fontSize: 16, fontWeight: "700" } }, props.title),
        h(Text, { style: { color: c.sub, fontSize: 13, marginTop: 4, lineHeight: 18 } }, props.subtitle)
      ),
      h(Switch, {
        value: !!props.value,
        disabled: !!props.disabled,
        onValueChange: props.onChange,
        trackColor: { true: c.on },
      })
    );
  }

  function Settings() {
    vendetta.storage.useProxy(storage);
    var c = palette();

    function set(key, label) {
      return function (v) {
        storage[key] = v;
        if (inCall()) apply(label + (v ? " ligado" : " desligado"));
      };
    }

    return h(
      ScrollView,
      { style: { flex: 1 }, contentContainerStyle: { paddingVertical: 16 } },
      h(Text, { style: { color: c.header, fontSize: 20, fontWeight: "800", paddingHorizontal: 16, marginBottom: 8 } }, "Na call"),
      h(Row, {
        c: c,
        title: "Fake mute e fake deafen",
        subtitle:
          "Os outros te veem mutado, ou sem som, e o seu microfone e o seu fone continuam ligados. Atalhos no chat: /fakemute e /fakedeafen.",
        value: storage.enabled,
        onChange: set("enabled", "Fake mute e fake deafen"),
      }),
      h(Row, {
        c: c,
        indent: true,
        disabled: !storage.enabled,
        title: "Fake mute",
        subtitle: "Te veem mutado. Cuidado: todo mundo na call continua te ouvindo.",
        value: storage.fakeMute,
        onChange: set("fakeMute", "Fake mute"),
      }),
      h(Row, {
        c: c,
        indent: true,
        disabled: !storage.enabled,
        title: "Fake deafen",
        subtitle: "Te veem sem som e mutado. Você continua ouvindo e falando.",
        value: storage.fakeDeafen,
        onChange: set("fakeDeafen", "Fake deafen"),
      }),
      h(Text, { style: { color: c.sub, fontSize: 13, paddingHorizontal: 16, marginTop: 14 } },
        statusText() + (inCall() ? "" : " (vale quando você entrar numa call)"))
    );
  }

  return {
    onLoad: function () {
      if (!patchSocket()) {
        // O gateway pode ainda não estar pronto logo que o app abre
        retryTimer = setInterval(function () {
          retries++;
          if (patchSocket() || retries >= 15) {
            clearInterval(retryTimer);
            retryTimer = null;
            if (!socketRef) toast("Fake Mute & Deafen: não achei a conexão de voz do Discord");
          }
        }, 2000);
      }
      unpatches.push(command("fakemute", "Liga ou desliga o fake mute", "fakeMute", "Fake mute ligado", "Fake mute desligado"));
      unpatches.push(command("fakedeafen", "Liga ou desliga o fake deafen", "fakeDeafen", "Fake deafen ligado", "Fake deafen desligado"));
    },

    onUnload: function () {
      if (retryTimer) clearInterval(retryTimer);
      retryTimer = null;
      var list = unpatches.splice(0);
      for (var i = 0; i < list.length; i++) safe(list[i]);
      // Sem o patch, manda o estado real de novo para ninguém ficar te vendo mutado à toa
      var s = socketRef;
      var current = voiceChannelId();
      if (s && lastReal && lastReal.channelId && (current === undefined || current === lastReal.channelId)) {
        var real = {};
        for (var k in lastReal) real[k] = lastReal[k];
        safe(function () { s.voiceStateUpdate(real); });
      }
      lastReal = null;
      socketRef = null;
    },

    settings: Settings,
  };
})()
