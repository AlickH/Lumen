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
  // 用指定方式试取一次地址，不落库、不改 DNS。
  api.post('/ip/detect', asyncRoute(async (req, res) => {
    const body = req.body || {};
    const family = body.family === 6 ? 6 : 4;
    res.json(await service.detectIp(family, body));
  }));

  api.get('/credentials', (req, res) => res.json({ credentials: service.credentials.list() }));
  api.post('/credentials', asyncRoute(async (req, res) => {
    res.status(201).json({ credential: await service.credentials.create(req.body || {}) });
  }));
  api.patch('/credentials/:id', asyncRoute(async (req, res) => {
    const credential = await service.credentials.update(req.params.id, req.body || {});
    if (!credential) return res.status(404).json({ error: '凭据不存在' });
    res.json({ credential });
  }));
  api.delete('/credentials/:id', asyncRoute(async (req, res) => {
    const used = [
      ...service.ddns.list().filter((item) => item.credentialId === req.params.id).map((item) => item.domain),
      ...service.certificates.list().filter((item) => item.credentialId === req.params.id).map((item) => item.name),
    ];
    if (used.length) {
      return res.status(409).json({ error: `凭据正在被使用：${used.slice(0, 5).join('、')}`, code: 'conflict' });
    }
    const removed = await service.credentials.remove(req.params.id);
    if (!removed) return res.status(404).json({ error: '凭据不存在' });
    res.json({ ok: true, credentials: service.credentials.list() });
  }));

  api.get('/ddns', (req, res) => res.json({ profiles: service.ddns.list() }));
  api.get('/ddns/providers', (req, res) => res.json({ providers: service.listDdnsProviders() }));
  api.post('/ddns', asyncRoute(async (req, res) => {
    res.status(201).json({ profile: await service.ddns.create(req.body || {}) });
  }));
  api.patch('/ddns/:id', asyncRoute(async (req, res) => {
    const profile = await service.ddns.update(req.params.id, req.body || {});
    if (!profile) return res.status(404).json({ error: '动态域名配置不存在' });
    res.json({ profile });
  }));
  api.delete('/ddns/:id', asyncRoute(async (req, res) => {
    const removed = await service.ddns.remove(req.params.id);
    if (!removed) return res.status(404).json({ error: '动态域名配置不存在' });
    res.json({ ok: true, profiles: service.ddns.list() });
  }));
  api.post('/ddns/:id/sync', asyncRoute(async (req, res) => {
    res.json(await service.ddns.runOne(req.params.id));
  }));
  api.post('/ddns/:id/records', asyncRoute(async (req, res) => {
    res.status(201).json({ profile: await service.ddns.addRecord(req.params.id, req.body || {}) });
  }));
  api.patch('/ddns/:id/records/:recordId', asyncRoute(async (req, res) => {
    res.json({ profile: await service.ddns.updateRecord(req.params.id, req.params.recordId, req.body || {}) });
  }));
  api.delete('/ddns/:id/records/:recordId', asyncRoute(async (req, res) => {
    res.json({ profile: await service.ddns.removeRecord(req.params.id, req.params.recordId) });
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
  // 签发可能持续数分钟（DNS 传播 + CA 验证），请求立即返回，结果写进证书状态。
  api.post('/certificates/:id/issue', asyncRoute(async (req, res) => {
    const { certificates } = service;
    if (!certificates.get(req.params.id)) return res.status(404).json({ error: '证书不存在' });
    if (certificates.isBusy(req.params.id)) {
      return res.status(409).json({ error: '该证书正在签发中，请稍后再试', code: 'conflict' });
    }
    void certificates.issue(req.params.id, { force: true }).catch(() => {});
    res.status(202).json({ certificate: certificates.getPublic(req.params.id) });
  }));
  api.post('/certificates/check', asyncRoute(async (req, res) => {
    if (service.certificates.isChecking()) {
      return res.status(409).json({ error: '正在检查证书，请稍后再试', code: 'conflict' });
    }
    void service.certificates.checkAll().catch((error) => logger.error('cert', `检查证书失败：${error.message}`));
    res.status(202).json({ started: true });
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

  api.post('/web/reload', asyncRoute(async (req, res) => {
    res.json({ stats: await service.proxy.reload() });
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
  api.post('/logs/clear', asyncRoute(async (req, res) => {
    await logger.clear();
    res.json({ ok: true });
  }));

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
