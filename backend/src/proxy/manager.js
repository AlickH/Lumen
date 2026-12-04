const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');
const { JsonCollection } = require('../store');
const { cleanText, randomId } = require('../util');
const { domainMatches } = require('../certificates/manager');

const RULE_TYPES = ['proxy', 'redirect', 'static'];

function normalizeRule(input) {
  const ruleType = RULE_TYPES.includes(input.ruleType) ? input.ruleType : 'proxy';
  return {
    id: cleanText(input.id, 40) || randomId('web_'),
    name: cleanText(input.name, 60),
    enabled: input.enabled !== false,
    listenHost: cleanText(input.listenHost, 60) || '0.0.0.0',
    port: Number(input.port) || 0,
    tls: Boolean(input.tls),
    certificateId: cleanText(input.certificateId, 40),
    ruleType,
    domain: cleanText(input.domain, 253).toLowerCase(),
    pathPrefix: cleanText(input.pathPrefix, 200) || '/',
    target: cleanText(input.target, 400),
    rewrite: input.rewrite !== false,
    preserveHost: Boolean(input.preserveHost),
    ignoreTlsVerify: input.ignoreTlsVerify !== false,
    addXForwarded: input.addXForwarded !== false,
    addXRealIp: input.addXRealIp !== false,
    basicAuth: cleanText(input.basicAuth, 2000),
    cors: Boolean(input.cors),
    websocket: input.websocket !== false,
    statusCode: [301, 302, 307, 308].includes(Number(input.statusCode)) ? Number(input.statusCode) : 302,
    connectTimeoutMs: Math.min(120000, Math.max(1000, Number(input.connectTimeoutMs) || 15000)),
    createdAt: Number(input.createdAt) || Date.now(),
  };
}

function parseBasicAuth(text) {
  const users = [];
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf(':');
    if (index === -1) {
      users.push({ user: trimmed, password: '' });
      continue;
    }
    users.push({ user: trimmed.slice(0, index), password: trimmed.slice(index + 1) });
  }
  return users;
}

function basicAuthOk(users, header) {
  if (!users.length) return true;
  if (!header || !header.startsWith('Basic ')) return false;
  let decoded;
  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  } catch {
    return false;
  }
  const index = decoded.indexOf(':');
  if (index === -1) return false;
  const user = decoded.slice(0, index);
  const password = decoded.slice(index + 1);
  return users.some((entry) => entry.user === user && entry.password === password);
}

function joinPaths(base, extra) {
  const left = base === '/' ? '' : String(base).replace(/\/+$/, '');
  const right = extra ? (extra.startsWith('/') ? extra : `/${extra}`) : '';
  if (!right) return left || '/';
  return `${left}${right}`;
}

function requestPathSuffix(rule, req) {
  const incoming = new URL(req.url, 'http://placeholder');
  let suffix = incoming.pathname;
  const prefix = rule.pathPrefix || '/';
  if (rule.rewrite && prefix !== '/' && suffix.startsWith(prefix)) {
    suffix = suffix.slice(prefix.length) || '/';
    if (!suffix.startsWith('/')) suffix = `/${suffix}`;
  }
  return { suffix, incoming };
}

function buildTargetUrl(rule, req) {
  const { suffix, incoming } = requestPathSuffix(rule, req);
  const target = new URL(rule.target);
  const basePath = target.pathname === '/' ? '' : target.pathname.replace(/\/+$/, '');
  target.pathname = joinPaths(basePath, suffix);
  target.search = incoming.search;
  return target;
}

function forwardHeaders(req, rule, target, clientIp) {
  const headers = { ...req.headers };
  delete headers.host;
  if (!rule.preserveHost) headers.host = target.host;
  if (rule.addXForwarded) {
    const prior = req.headers['x-forwarded-for'];
    headers['x-forwarded-for'] = prior ? `${prior}, ${clientIp}` : clientIp;
    headers['x-forwarded-proto'] = req.socket.encrypted ? 'https' : 'http';
    headers['x-forwarded-host'] = req.headers.host || '';
  }
  if (rule.addXRealIp) headers['x-real-ip'] = clientIp;
  return headers;
}

function corsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Max-Age', '86400');
}

class WebProxyManager {
  constructor({ dataDir, logger, settings, certificates }) {
    this.logger = logger;
    this.settings = settings;
    this.certificates = certificates;
    this.store = new JsonCollection({ file: `${dataDir}/web-rules.json`, normalize: normalizeRule });
    this.listeners = new Map();
    this.counters = new Map();
    this.agents = this.createAgents();
    this.stats = { requests: 0, activeConnections: 0, listeners: 0 };
  }

  async init() {
    await this.store.init();
    return this;
  }

  listenKey(rule) {
    return `${rule.listenHost}:${rule.port}:${rule.tls ? 'tls' : 'plain'}`;
  }

  countersFor(id) {
    if (!this.counters.has(id)) this.counters.set(id, { requests: 0, lastRequestAt: 0 });
    return this.counters.get(id);
  }

  publicRule(rule) {
    const entry = this.listeners.get(this.listenKey(rule));
    const counter = this.countersFor(rule.id);
    return {
      ...rule,
      active: Boolean(rule.enabled && entry && entry.rules.has(rule.id)),
      listenError: entry?.errors?.get(rule.id) || '',
      requests: counter.requests,
      lastRequestAt: counter.lastRequestAt,
    };
  }

  list() {
    return this.store.list().map((rule) => this.publicRule(rule));
  }

  get(id) {
    return this.store.get(id);
  }

  async create(payload) {
    const rule = this.validate({ ...payload, id: '' });
    const created = await this.store.add(rule);
    if (this.settings.get().webEnabled) await this.applyRule(created);
    return this.publicRule(this.store.get(created.id));
  }

  async update(id, payload) {
    const current = this.store.get(id);
    if (!current) return null;
    const merged = this.validate({ ...current, ...payload, id });
    await this.detachRule(current);
    const updated = await this.store.update(id, merged);
    if (updated && this.settings.get().webEnabled) await this.applyRule(updated);
    return this.publicRule(this.store.get(id));
  }

  async remove(id) {
    const record = this.store.get(id);
    if (!record) return false;
    await this.detachRule(record);
    this.counters.delete(id);
    return this.store.remove(id);
  }

  validate(input) {
    const rule = normalizeRule(input);
    if (!rule.name) rule.name = rule.domain || `规则 ${rule.port}`;
    if (!rule.port || rule.port < 1 || rule.port > 65535) {
      const error = new Error('监听端口必须是 1-65535');
      error.status = 400;
      throw error;
    }
    if (!rule.pathPrefix.startsWith('/')) rule.pathPrefix = `/${rule.pathPrefix}`;
    if (rule.ruleType === 'proxy') {
      if (!rule.target) {
        const error = new Error('反向代理需要填写后端地址');
        error.status = 400;
        throw error;
      }
      let parsed;
      try {
        parsed = new URL(rule.target);
      } catch {
        const error = new Error('后端地址必须是完整的 http:// 或 https:// 地址');
        error.status = 400;
        throw error;
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        const error = new Error('后端地址只支持 http 与 https');
        error.status = 400;
        throw error;
      }
      rule.target = parsed.toString();
    }
    if (rule.ruleType === 'redirect' && !rule.target) {
      const error = new Error('重定向需要填写目标地址');
      error.status = 400;
      throw error;
    }
    if (rule.ruleType === 'static') {
      if (!rule.target || !path.isAbsolute(rule.target)) {
        const error = new Error('静态站点需要填写绝对路径');
        error.status = 400;
        throw error;
      }
      if (!fs.existsSync(rule.target)) {
        const error = new Error(`静态目录不存在：${rule.target}`);
        error.status = 400;
        throw error;
      }
    }
    if (rule.tls && !rule.certificateId) {
      const error = new Error('启用 TLS 的规则必须选择证书');
      error.status = 400;
      throw error;
    }
    return rule;
  }

  async reloadCertificates() {
    for (const entry of this.listeners.values()) {
      if (entry.server && entry.rules.size && Array.from(entry.rules.values()).some((rule) => rule.tls)) {
        await this.refreshContext(entry);
      }
    }
  }

  createAgents() {
    return {
      http: new http.Agent({ keepAlive: true, maxSockets: 64 }),
      https: new https.Agent({ keepAlive: true, maxSockets: 64 }),
    };
  }

  async start() {
    if (!this.settings.get().webEnabled) return;
    this.agents = this.createAgents();
    for (const rule of this.store.list()) {
      if (rule.enabled) await this.applyRule(rule);
    }
  }

  async stop() {
    this.agents.http.destroy();
    this.agents.https.destroy();
    for (const key of Array.from(this.listeners.keys())) {
      const entry = this.listeners.get(key);
      this.listeners.delete(key);
      await closeServer(entry?.server);
    }
    this.stats.listeners = 0;
  }

  async applyRule(rule) {
    if (!rule.enabled) {
      await this.detachRule(rule);
      return;
    }
    const key = this.listenKey(rule);
    let entry = this.listeners.get(key);
    if (entry) {
      entry.rules.set(rule.id, rule);
      if (rule.tls) await this.refreshContext(entry);
      return;
    }
    entry = { server: null, rules: new Map([[rule.id, rule]]), errors: new Map(), context: null };
    this.listeners.set(key, entry);
    await this.startListener(rule, entry);
  }

  async detachRule(rule) {
    const key = this.listenKey(rule);
    const entry = this.listeners.get(key);
    if (!entry) return;
    entry.rules.delete(rule.id);
    entry.errors.delete(rule.id);
    if (entry.rules.size === 0) {
      this.listeners.delete(key);
      await closeServer(entry.server);
      this.stats.listeners = this.listeners.size;
    }
  }

  async refreshContext(entry) {
    const rule = Array.from(entry.rules.values()).find((item) => item.enabled && item.certificateId);
    if (!rule) return;
    const pem = await this.certificates.readPemById(rule.certificateId);
    if (!pem) {
      entry.errors.set(rule.id, '证书不可用，HTTPS 监听已跳过');
      this.logger.error('web', `规则 ${rule.name} 的证书不可用`);
      return;
    }
    try {
      entry.context = tls.createSecureContext({ cert: pem.certificatePem, key: pem.keyPem });
      entry.errors.delete(rule.id);
    } catch (error) {
      entry.errors.set(rule.id, `证书加载失败：${error.message}`);
      this.logger.error('web', `规则 ${rule.name} 证书加载失败：${error.message}`);
    }
  }

  async startListener(rule, entry) {
    const isTls = rule.tls;
    const handler = (req, res) => this.handleRequest(entry, req, res);
    const server = isTls
      ? https.createServer({ SNICallback: (name, callback) => this.sniCallback(entry, name, callback) }, handler)
      : http.createServer(handler);
    entry.server = server;

    if (isTls) await this.refreshContext(entry);
    if (isTls && !entry.context) {
      this.listeners.delete(this.listenKey(rule));
      entry.errors.set(rule.id, '没有可用证书，HTTPS 监听未启动');
      this.logger.error('web', `规则 ${rule.name} 未启动：没有可用证书`);
      return;
    }

    server.on('upgrade', (req, socket, head) => this.handleUpgrade(entry, req, socket, head));
    server.on('clientError', (error, socket) => {
      if (error.code !== 'ECONNRESET' && socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    });
    server.on('connection', (socket) => {
      this.stats.activeConnections += 1;
      socket.on('close', () => {
        this.stats.activeConnections = Math.max(0, this.stats.activeConnections - 1);
      });
    });

    await new Promise((resolve) => {
      const onError = (error) => {
        server.off('listening', onListening);
        this.listeners.delete(this.listenKey(rule));
        entry.errors.set(rule.id, `端口 ${rule.port} 监听失败：${error.message}`);
        this.logger.error('web', `Web 规则 ${rule.name} 监听 ${rule.listenHost}:${rule.port} 失败：${error.message}`);
        resolve();
      };
      const onListening = () => {
        server.off('error', onError);
        this.stats.listeners = this.listeners.size;
        this.logger.info('web', `Web 规则 ${rule.name} 已监听 ${rule.port}${isTls ? '（TLS）' : ''}`);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(rule.port, rule.listenHost);
    });
  }

  async sniCallback(entry, servername, callback) {
    const host = String(servername || '').toLowerCase();
    const rule = Array.from(entry.rules.values()).find(
      (item) => item.enabled && item.domain && domainMatches(item.domain, host),
    );
    if (rule) {
      const pem = await this.certificates.readPemById(rule.certificateId);
      if (pem) {
        try {
          return callback(null, tls.createSecureContext({ cert: pem.certificatePem, key: pem.keyPem }));
        } catch (error) {
          this.logger.error('web', `SNI 证书加载失败：${error.message}`);
        }
      }
    }
    if (entry.context) return callback(null, entry.context);
    return callback(new Error(`没有可用于 ${servername || '默认'} 的证书`));
  }

  matchRule(entry, req) {
    const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
    const pathname = new URL(req.url, 'http://placeholder').pathname;
    const rules = Array.from(entry.rules.values()).filter((rule) => rule.enabled);
    const byHost = rules.filter((rule) => (rule.domain ? domainMatches(rule.domain, host) : false));
    const byPath = rules.filter((rule) => (rule.pathPrefix === '/' ? false : pathname.startsWith(rule.pathPrefix)));
    const candidates = [...byHost, ...byPath.filter((rule) => !byHost.includes(rule))];
    if (candidates.length) {
      candidates.sort(
        (a, b) =>
          (b.domain?.length || 0) - (a.domain?.length || 0) || (b.pathPrefix?.length || 0) - (a.pathPrefix?.length || 0),
      );
      return candidates[0];
    }
    return rules.find((rule) => !rule.domain) || null;
  }

  clientIp(req) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return forwarded || req.socket.remoteAddress || '';
  }

  handleRequest(entry, req, res) {
    const rule = this.matchRule(entry, req);
    if (!rule) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Lumen: 没有匹配的 Web 服务规则');
      return;
    }
    const counter = this.countersFor(rule.id);
    counter.requests += 1;
    counter.lastRequestAt = Date.now();
    this.stats.requests += 1;

    if (rule.cors) corsHeaders(res);
    if (rule.basicAuth && !basicAuthOk(parseBasicAuth(rule.basicAuth), req.headers.authorization)) {
      res.writeHead(401, {
        'WWW-Authenticate': 'Basic realm="Lumen"',
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end('需要认证');
      return;
    }
    if (req.method === 'OPTIONS' && rule.cors) {
      res.writeHead(204);
      res.end();
      return;
    }

    if (rule.ruleType === 'redirect') {
      this.handleRedirect(rule, req, res);
      return;
    }
    if (rule.ruleType === 'static') {
      this.handleStatic(rule, req, res);
      return;
    }
    this.handleProxy(rule, req, res);
  }

  handleRedirect(rule, req, res) {
    const { suffix, incoming } = requestPathSuffix(rule, req);
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    const rendered = rule.target
      .replace(/\{host\}/g, host)
      .replace(/\{port\}/g, String(req.socket.localPort))
      .replace(/\{hostAndPort\}/g, req.headers.host || '')
      .replace(/\{path\}/g, incoming.pathname)
      .replace(/\{PATH\}/g, incoming.pathname.replace(/^\//, ''))
      .replace(/\{args\}/g, incoming.search)
      .replace(/\{Args\}/g, incoming.search.replace(/^\?/, ''))
      .replace(/\{ClientIP\}/g, this.clientIp(req));
    let location = rendered;
    try {
      const resolved = new URL(rendered);
      if (!rule.target.includes('{path}') && !rule.target.includes('{PATH}')) {
        resolved.pathname = joinPaths(resolved.pathname, suffix);
        resolved.search = incoming.search;
      }
      location = resolved.toString();
    } catch {
      location = rendered;
    }
    res.writeHead(rule.statusCode, { Location: location, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`正在跳转到 ${location}`);
  }

  handleStatic(rule, req, res) {
    const { suffix } = requestPathSuffix(rule, req);
    const root = path.resolve(rule.target);
    const target = path.resolve(root, `.${suffix.startsWith('/') ? suffix : `/${suffix}`}`);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('禁止访问');
      return;
    }
    let filePath = target;
    try {
      if (fs.statSync(filePath).isDirectory()) filePath = path.join(filePath, 'index.html');
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('文件不存在');
      return;
    }
    fs.readFile(filePath, (error, data) => {
      if (error) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('文件不存在');
        return;
      }
      res.writeHead(200, { 'Content-Type': guessMime(filePath), 'Content-Length': data.length });
      res.end(data);
    });
  }

  handleProxy(rule, req, res) {
    let target;
    try {
      target = buildTargetUrl(rule, req);
    } catch (error) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`后端地址无效：${error.message}`);
      return;
    }
    const isHttps = target.protocol === 'https:';
    const transport = isHttps ? https : http;
    const upstream = transport.request(
      {
        protocol: target.protocol,
        agent: isHttps ? this.agents.https : this.agents.http,
        hostname: target.hostname,
        port: target.port || (isHttps ? 443 : 80),
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers: forwardHeaders(req, rule, target, this.clientIp(req)),
        timeout: rule.connectTimeoutMs,
        ...(isHttps && rule.ignoreTlsVerify ? { rejectUnauthorized: false } : {}),
      },
      (upstreamRes) => {
        const responseHeaders = { ...upstreamRes.headers };
        if (rule.cors) {
          responseHeaders['access-control-allow-origin'] = '*';
          responseHeaders['access-control-allow-methods'] = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
        }
        res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
        upstreamRes.pipe(res);
      },
    );
    upstream.on('timeout', () => upstream.destroy(new Error('连接后端超时')));
    upstream.on('error', (error) => {
      this.logger.error('web', `${rule.name} 代理到 ${target.origin} 失败：${error.message}`);
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`无法访问后端服务：${error.message}`);
      } else {
        res.destroy(error);
      }
    });
    req.pipe(upstream);
  }

  handleUpgrade(entry, req, socket, head) {
    const rule = this.matchRule(entry, req);
    if (!rule || rule.ruleType !== 'proxy' || !rule.websocket) {
      socket.destroy();
      return;
    }
    let target;
    try {
      target = buildTargetUrl(rule, req);
    } catch {
      socket.destroy();
      return;
    }
    const isHttps = target.protocol === 'https:';
    const transport = isHttps ? https : http;
    const headers = forwardHeaders(req, rule, target, this.clientIp(req));
    headers.connection = 'Upgrade';
    headers.upgrade = req.headers.upgrade || 'websocket';
    const upstream = transport.request({
      protocol: target.protocol,
      agent: isHttps ? this.agents.https : this.agents.http,
      hostname: target.hostname,
      port: target.port || (isHttps ? 443 : 80),
      method: req.method,
      path: `${target.pathname}${target.search}`,
      headers,
      ...(isHttps && rule.ignoreTlsVerify ? { rejectUnauthorized: false } : {}),
    });
    upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
      const lines = Object.entries(upstreamRes.headers).map(([key, value]) => `${key}: ${value}`);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (upstreamHead?.length) socket.write(upstreamHead);
      if (head?.length) upstreamSocket.write(head);
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
      upstreamSocket.on('error', () => socket.destroy());
      socket.on('error', () => upstreamSocket.destroy());
    });
    upstream.on('response', (upstreamRes) => {
      const lines = Object.entries(upstreamRes.headers).map(([key, value]) => `${key}: ${value}`);
      socket.write(`HTTP/1.1 ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n${lines.join('\r\n')}\r\n\r\n`);
      upstreamRes.pipe(socket);
    });
    upstream.on('error', (error) => {
      this.logger.error('web', `${rule.name} WebSocket 代理失败：${error.message}`);
      socket.destroy();
    });
    upstream.end();
  }
}

function closeServer(server) {
  if (!server) return Promise.resolve();
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
    setTimeout(resolve, 1500).unref?.();
  });
}

function guessMime(filePath) {
  const ext = String(filePath).toLowerCase().split('.').pop();
  const types = {
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    js: 'application/javascript; charset=utf-8',
    mjs: 'application/javascript; charset=utf-8',
    json: 'application/json; charset=utf-8',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    webp: 'image/webp',
    ico: 'image/x-icon',
    txt: 'text/plain; charset=utf-8',
    woff: 'font/woff',
    woff2: 'font/woff2',
  };
  return types[ext] || 'application/octet-stream';
}

module.exports = { WebProxyManager, normalizeRule, parseBasicAuth, buildTargetUrl };
