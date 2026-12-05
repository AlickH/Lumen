const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { AppError } = require('./errors');

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
  );
  next();
}

function createApp({ env, service, logger }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use(securityHeaders);

  app.use((req, res, next) => {
    if (req.url === '/healthz' || req.url === `${env.gatewayPrefix}/healthz`) {
      return res.json({ ok: true, version: env.version });
    }
    return next();
  });

  app.use((req, res, next) => {
    if (!env.gatewayPrefix) return next();
    if (req.url === env.gatewayPrefix) {
      req.url = '/';
    } else if (req.url.startsWith(`${env.gatewayPrefix}/`)) {
      req.url = req.url.slice(env.gatewayPrefix.length);
    } else if (!env.dev) {
      return res.status(404).json({ error: 'Not Found' });
    }
    return next();
  });

  app.use(express.json({ limit: '2mb' }));

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const userId = req.headers['x-trim-userid'];
    const isAdmin = req.headers['x-trim-isadmin'] === 'true';
    if (!userId) {
      if (!env.allowNoAuth) return res.status(401).json({ error: '请通过飞牛 fnOS 统一网关访问' });
      req.user = { id: 'local', username: 'local', isAdmin: true, local: true };
      return next();
    }
    if (!isAdmin) return res.status(403).json({ error: '仅管理员可以管理域名、证书与代理' });
    req.user = {
      id: String(userId),
      username: String(req.headers['x-trim-username'] || ''),
      isAdmin: true,
      local: false,
    };
    return next();
  });

  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (req.get('x-lumen-request') !== '1') {
      return res.status(403).json({ error: '缺少请求标识，请刷新页面重试' });
    }
    return next();
  });

  const api = express.Router();
  api.get('/health', (req, res) => res.json({ ok: true, version: env.version }));
  api.get('/me', (req, res) => res.json({ user: req.user }));

  api.get('/status', asyncRoute(async (req, res) => res.json(await service.getStatus())));
  api.get('/settings', (req, res) => res.json({ settings: service.settings.get() }));
  api.patch('/settings', asyncRoute(async (req, res) => {
    const settings = await service.updateSettings(req.body || {});
    res.json({ settings, status: await service.getStatus() });
  }));

  api.get('/ip/detect', asyncRoute(async (req, res) => {
    const family = req.query.family === '6' || req.query.family === 6 ? 6 : 4;
    res.json(await service.detectIp(family));
  }));

  api.get('/ddns', (req, res) => res.json({ records: service.ddns.list() }));
  api.get('/ddns/providers', (req, res) => res.json({ providers: service.listDdnsProviders() }));
  api.post('/ddns', asyncRoute(async (req, res) => {
    res.status(201).json({ record: await service.ddns.create(req.body || {}) });
  }));
  api.patch('/ddns/:id', asyncRoute(async (req, res) => {
    const record = await service.ddns.update(req.params.id, req.body || {});
    if (!record) return res.status(404).json({ error: '动态域名任务不存在' });
    res.json({ record });
  }));
  api.delete('/ddns/:id', asyncRoute(async (req, res) => {
    const removed = await service.ddns.remove(req.params.id);
    if (!removed) return res.status(404).json({ error: '动态域名任务不存在' });
    res.json({ ok: true, records: service.ddns.list() });
  }));
  api.post('/ddns/:id/sync', asyncRoute(async (req, res) => {
    res.json(await service.ddns.runOne(req.params.id));
  }));
  api.post('/ddns/run', asyncRoute(async (req, res) => {
    res.json(await service.ddns.runAll('manual'));
  }));

  api.get('/certificates', (req, res) => res.json({ certificates: service.certificates.list() }));
  api.post('/certificates', asyncRoute(async (req, res) => {
    res.status(201).json({ certificate: await service.certificates.create(req.body || {}) });
  }));
  api.patch('/certificates/:id', asyncRoute(async (req, res) => {
    const certificate = await service.certificates.update(req.params.id, req.body || {});
    if (!certificate) return res.status(404).json({ error: '证书不存在' });
    res.json({ certificate });
  }));
  api.delete('/certificates/:id', asyncRoute(async (req, res) => {
    const removed = await service.certificates.remove(req.params.id);
    if (!removed) return res.status(404).json({ error: '证书不存在' });
    res.json({ ok: true, certificates: service.certificates.list() });
  }));
  api.post('/certificates/:id/issue', asyncRoute(async (req, res) => {
    res.json({ certificate: await service.certificates.issue(req.params.id, { force: true }) });
  }));
  api.post('/certificates/check', asyncRoute(async (req, res) => {
    res.json(await service.certificates.checkAll());
  }));
  api.post('/certificates/:id/refresh', asyncRoute(async (req, res) => {
    res.json({ certificate: await service.certificates.refreshFromPath(req.params.id) });
  }));
  api.get('/certificates/:id/download', asyncRoute(async (req, res) => {
    const record = service.certificates.get(req.params.id);
    if (!record) return res.status(404).json({ error: '证书不存在' });
    const pem = await service.certificates.readPem(record);
    if (!pem) return res.status(404).json({ error: '证书文件不存在' });
    const type = req.query.type === 'key' ? 'key' : 'crt';
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${record.domains[0] || record.name}.${type === 'key' ? 'key' : 'crt'}"`);
    res.send(type === 'key' ? pem.keyPem : pem.certificatePem);
  }));

  api.get('/web', (req, res) => res.json({ rules: service.proxy.list(), stats: service.proxy.stats }));
  api.post('/web', asyncRoute(async (req, res) => {
    res.status(201).json({ rule: await service.proxy.create(req.body || {}) });
  }));
  api.patch('/web/:id', asyncRoute(async (req, res) => {
    const rule = await service.proxy.update(req.params.id, req.body || {});
    if (!rule) return res.status(404).json({ error: 'Web 服务规则不存在' });
    res.json({ rule });
  }));
  api.delete('/web/:id', asyncRoute(async (req, res) => {
    const removed = await service.proxy.remove(req.params.id);
    if (!removed) return res.status(404).json({ error: 'Web 服务规则不存在' });
    res.json({ ok: true, rules: service.proxy.list() });
  }));

  api.post('/web/:id/subrules', asyncRoute(async (req, res) => {
    res.status(201).json({ rule: await service.proxy.addSubrule(req.params.id, req.body || {}) });
  }));
  api.patch('/web/:id/subrules/:subId', asyncRoute(async (req, res) => {
    res.json({ rule: await service.proxy.updateSubrule(req.params.id, req.params.subId, req.body || {}) });
  }));
  api.delete('/web/:id/subrules/:subId', asyncRoute(async (req, res) => {
    res.json({ rule: await service.proxy.removeSubrule(req.params.id, req.params.subId) });
  }));

  api.post('/import/lucky', asyncRoute(async (req, res) => {
    res.json(await service.importFromLucky(req.body || {}));
  }));

  api.get('/frp', asyncRoute(async (req, res) => {
    res.json({ instances: service.frp.list(), version: await service.frp.version() });
  }));
  api.post('/frp', asyncRoute(async (req, res) => {
    res.status(201).json({ instance: await service.frp.create(req.body || {}) });
  }));
  api.patch('/frp/:id', asyncRoute(async (req, res) => {
    const instance = await service.frp.update(req.params.id, req.body || {});
    if (!instance) return res.status(404).json({ error: 'FRP 实例不存在' });
    res.json({ instance });
  }));
  api.delete('/frp/:id', asyncRoute(async (req, res) => {
    const removed = await service.frp.remove(req.params.id);
    if (!removed) return res.status(404).json({ error: 'FRP 实例不存在' });
    res.json({ ok: true, instances: service.frp.list() });
  }));
  api.post('/frp/:id/start', asyncRoute(async (req, res) => {
    res.json({ instance: await service.frp.start(req.params.id) });
  }));
  api.post('/frp/:id/stop', asyncRoute(async (req, res) => {
    res.json({ instance: await service.frp.stop(req.params.id) });
  }));
  api.post('/frp/:id/restart', asyncRoute(async (req, res) => {
    res.json({ instance: await service.frp.restart(req.params.id) });
  }));
  api.post('/frp/:id/reload', asyncRoute(async (req, res) => {
    res.json({ instance: await service.frp.reload(req.params.id) });
  }));
  api.post('/frp/:id/proxies', asyncRoute(async (req, res) => {
    res.status(201).json({ instance: await service.frp.addProxy(req.params.id, req.body || {}) });
  }));
  api.patch('/frp/:id/proxies/:proxyId', asyncRoute(async (req, res) => {
    res.json({ instance: await service.frp.updateProxy(req.params.id, req.params.proxyId, req.body || {}) });
  }));
  api.delete('/frp/:id/proxies/:proxyId', asyncRoute(async (req, res) => {
    res.json({ instance: await service.frp.removeProxy(req.params.id, req.params.proxyId) });
  }));
  api.post('/frp/:id/visitors', asyncRoute(async (req, res) => {
    res.status(201).json({ instance: await service.frp.addVisitor(req.params.id, req.body || {}) });
  }));
  api.patch('/frp/:id/visitors/:visitorId', asyncRoute(async (req, res) => {
    res.json({ instance: await service.frp.updateVisitor(req.params.id, req.params.visitorId, req.body || {}) });
  }));
  api.delete('/frp/:id/visitors/:visitorId', asyncRoute(async (req, res) => {
    res.json({ instance: await service.frp.removeVisitor(req.params.id, req.params.visitorId) });
  }));

  api.get('/frp/:id/config', asyncRoute(async (req, res) => {
    const config = service.frp.renderConfig(req.params.id);
    if (!config) return res.status(404).json({ error: 'FRP 实例不存在' });
    res.type('text/plain').send(config);
  }));
  api.get('/frp/:id/logs', (req, res) => {
    res.json({ logs: service.frp.logs(req.params.id) });
  });

  api.get('/backup', asyncRoute(async (req, res) => {
    res.setHeader('Content-Disposition', 'attachment; filename="lumen-backup.json"');
    res.json(await service.exportBackup());
  }));
  api.post('/restore', asyncRoute(async (req, res) => {
    res.json({ status: await service.importBackup(req.body) });
  }));

  api.get('/logs', asyncRoute(async (req, res) => {
    const since = Number(req.query.since) || 0;
    const limit = Number(req.query.limit) || 300;
    res.json({ entries: logger.list({ since, limit }), latestId: logger.latestId() });
  }));
  api.post('/logs/clear', (req, res) => {
    logger.clear();
    res.json({ ok: true });
  });

  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在' }));

  const indexFile = path.join(env.webDir, 'index.html');
  if (fs.existsSync(indexFile)) {
    app.use(express.static(env.webDir, {
      index: false,
      etag: true,
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }));
    app.get(/.*/, (req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
      if (!req.accepts('html')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(indexFile);
    });
  } else {
    app.get('/', (req, res) => {
      res.status(503).type('text/plain').send('前端尚未构建，请运行 npm run build:frontend');
    });
  }

  app.use((req, res) => {
    res.status(404).json({ error: 'Not Found' });
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof AppError) {
      return res.status(error.status).json({ error: error.message, code: error.code, details: error.details });
    }
    if (error?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: '请求 JSON 格式错误' });
    }
    if (error?.type === 'entity.too.large') {
      return res.status(413).json({ error: '请求内容过大' });
    }
    if (error?.status && error.status < 500) {
      return res.status(error.status).json({ error: error.message });
    }
    logger.error('http', error.stack || error.message);
    return res.status(500).json({ error: '服务器内部错误' });
  });

  return app;
}

module.exports = { createApp };
