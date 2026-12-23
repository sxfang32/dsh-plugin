  const NS = 'token-lens';
  const PANEL_ID = 'token-lens';
  const RPC_CHANNEL = '/token-lens';
  const RPC_METHOD = 'summary';

  function TokenLensIcon({ size = 18, active = false }) {
    return React.createElement(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 20 20',
        fill: 'none',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      React.createElement('circle', { cx: 10, cy: 10, r: 7, stroke: 'currentColor', strokeWidth: active ? 1.9 : 1.5, opacity: active ? 1 : 0.88 }),
      React.createElement('path', {
        d: 'M10 5.4v4.8l3.2 1.9',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        opacity: active ? 1 : 0.88,
      }),
      React.createElement('circle', { cx: 15.1, cy: 5.3, r: 2.3, fill: '#3BA08E' }),
    );
  }

  function TokenLensPage(props) {
    const hostRef = React.useRef(null);
    const callRef = React.useRef(props.load);
    callRef.current = props.load;
    const saveSettingsRef = React.useRef(props.saveSettings);
    saveSettingsRef.current = props.saveSettings;

    React.useEffect(() => {
      const host = hostRef.current;
      if (!host) return undefined;
      let root;
      try {
        root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
      } catch {
        root = host;
      }
      let dispose;
      try {
        dispose = mountTokenLens(root, {
          call: (refresh, windowDays, signal) => callRef.current(refresh, windowDays, signal),
          saveSettings: (settings, signal) => saveSettingsRef.current(settings, signal),
          css: CLIENT_CSS,
          template: TEMPLATE,
        });
      } catch (error) {
        const message = document.createElement('div');
        message.setAttribute('role', 'alert');
        message.style.cssText = 'padding:24px;color:var(--dsw-alias-label-secondary);font:14px/1.6 system-ui,sans-serif;';
        message.textContent = `Token Lens 无法启动：${error instanceof Error ? error.message : String(error)}`;
        root.appendChild(message);
        return undefined;
      }
      return () => {
        try {
          dispose?.();
        } catch {
          // The page is already leaving; remaining cleanup should not break slot teardown.
        }
      };
    }, []);

    return React.createElement('div', {
      ref: hostRef,
      className: 'tl-host',
      style: { display: 'block', height: '100%', minHeight: 0 },
    });
  }

  return {
    inject: ['slots', 'connection', 'locale'],
    apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, {
        zh: { panel: 'Token 用量' },
        en: { panel: 'Token usage' },
      }), 'token-lens: dictionaries');
      const t = ctx.locale.bind(NS);
      const connection = ctx.get('connection');

      const load = (refresh, windowDays, signal) => {
        if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
          return Promise.resolve({
            ok: false,
            error: { code: 'token-lens/no-connection', message: 'Connection service is unavailable.', details: {} },
          });
        }
        return connection.rpc.call(RPC_CHANNEL, RPC_METHOD, {
          refresh: refresh === true,
          windowDays,
        }, signal);
      };

      const saveSettings = (settings, signal) => {
        if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
          return Promise.resolve({ ok: false, error: { code: 'token-lens/no-connection', message: 'Connection service is unavailable.', details: {} } });
        }
        return connection.rpc.call(RPC_CHANNEL, 'saveSettings', { settings }, signal);
      };

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: () => ({ load, saveSettings }),
      }, TokenLensPage));

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 30,
        label: () => t('panel'),
        locale: NS,
      }, TokenLensIcon));
    },
  };
