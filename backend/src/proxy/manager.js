const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const tls = require('node:tls');
const crypto = require('node:crypto');
const { JsonCollection } = require('../store');
const { cleanText, randomId } = require('../util');
const { domainMatches } = require('../certificates/manager');

const SUBRULE_TYPES = ['proxy', 'redirect', 'static'];

// 子规则：一条「哪个域名/路径 → 转发到哪」的转发规则，归属于某个监听规则。
function normalizeSubrule(input) {
  return {
    id: cleanText(input.id, 40) || randomId('sub_'),
    name: cleanText(input.name, 60),
    enabled: input.enabled !== false,
    domains: Array.isArray(input.domains)
      ? input.domains.map((item) => cleanText(item, 253).toLowerCase()).filter(Boolean)
      : cleanText(input.domain, 253).toLowerCase()
        ? [cleanText(input.domain, 253).toLowerCase()]
        : [],
    pathPrefix: cleanText(input.pathPrefix, 200) || '/',
    target: cleanText(input.target, 400),
    ruleType: SUBRULE_TYPES.includes(input.ruleType) ? input.ruleType : 'proxy',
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
  };
}

// 监听规则：一个端口 + 一个证书 + 若干子规则。
function normalizeListener(input) {
  const subrules = Array.isArray(input.subrules) ? input.subrules.map(normalizeSubrule) : [];
  return {
    id: cleanText(input.id, 40) || randomId('web_'),
    name: cleanText(input.name, 60),
    enabled: input.enabled !== false,
    listenHost: cleanText(input.listenHost, 60) || '0.0.0.0',
    port: Number(input.port) || 0,
    tls: Boolean(input.tls),
    certificateId: cleanText(input.certificateId, 40),
    // 没有子规则命中时使用的兜底转发。
    defaultSubrule: input.defaultSubrule ? normalizeSubrule(input.defaultSubrule) : null,
    subrules,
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
  return users.some((entry) => safeEqual(entry.user, user) && safeEqual(entry.password, password));
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// 两条监听规则能否同时绑定端口：相同地址必然冲突，通配地址覆盖同族地址。
// 0.0.0.0 只占 IPv4，:: 在未开 ipv6Only 时同时占用 IPv4。
function hostsOverlap(leftHost, rightHost) {
  const left = leftHost || '0.0.0.0';
  const right = rightHost || '0.0.0.0';
  if (left === right) return true;
  if (left === '::' || right === '::') return true;
  if (left === '0.0.0.0') return !net.isIPv6(right);
  if (right === '0.0.0.0') return !net.isIPv6(left);
  return false;
}

// 路径前缀按路径段匹配，/api 不应命中 /apixyz。
function pathPrefixMatches(prefix, pathname) {
  if (!prefix || prefix === '/') return false;
  const base = prefix.replace(/\/+$/, '');
  return pathname === base || pathname.startsWith(`${base}/`);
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

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

function forwardHeaders(req, rule, target, clientIp) {
  const headers = { ...req.headers };
  for (const name of HOP_BY_HOP) delete headers[name];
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
    this.store = new JsonCollection({ file: `${dataDir}/web-rules.json`, normalize: normalizeListener });
    this.listeners = new Map();
    // 端口被其他规则占用的规则，等占用方解除后重试。
    this.blocked = new Set();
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

  publicListener(rule) {
    const entry = this.listeners.get(this.listenKey(rule));
    return {
      ...rule,
      subrules: rule.subrules.map((sub) => {
        const counter = this.countersFor(sub.id);
        return {
          ...sub,
          requests: counter.requests,
          lastRequestAt: counter.lastRequestAt,
          status: entry?.subErrors?.get(sub.id) || '',
        };
      }),
      active: Boolean(rule.enabled && entry && entry.listener?.id === rule.id),
      listenError: entry?.errors?.get(rule.id) || '',
      requests: rule.subrules.reduce((sum, sub) => sum + (this.countersFor(sub.id).requests || 0), 0),
    };
  }

  list() {
    return this.store.list().map((rule) => this.publicListener(rule));
  }

  get(id) {
    return this.store.get(id);
  }

  validate(input) {
    const rule = normalizeListener(input);
    if (!rule.name) rule.name = `规则 ${rule.port}`;
    if (!rule.port || rule.port < 1 || rule.port > 65535) {
      throw Object.assign(new Error('监听端口必须是 1-65535'), { status: 400 });
    }
    if (rule.enabled) {
      const conflict = this.store.list().find((other) => other.id !== rule.id
        && other.enabled
        && other.port === rule.port
        && hostsOverlap(other.listenHost, rule.listenHost));
      if (conflict) {
        throw Object.assign(new Error(`端口 ${rule.port} 已被规则「${conflict.name}」使用`), { status: 409, code: 'conflict' });
      }
    }
    if (rule.tls && !rule.certificateId) {
      throw Object.assign(new Error('启用 TLS 的规则必须选择证书'), { status: 400 });
    }
    const seen = new Set();
    for (const sub of rule.subrules) {
      this.validateSubrule(sub);
      if (seen.has(sub.id)) {
        throw Object.assign(new Error(`子规则重复：${sub.name || sub.id}`), { status: 400 });
      }
      seen.add(sub.id);
    }
    if (rule.defaultSubrule) this.validateSubrule(rule.defaultSubrule);
    return rule;
  }

  validateSubrule(sub) {
    if (!sub.name) sub.name = sub.domains[0] || sub.pathPrefix || '子规则';
    if (sub.ruleType === 'proxy') {
      if (!sub.target) throw Object.assign(new Error(`子规则「${sub.name}」需要填写后端地址`), { status: 400 });
      let parsed;
      try {
        parsed = new URL(sub.target);
      } catch {
        throw Object.assign(new Error(`子规则「${sub.name}」的后端地址必须是完整的 http:// 或 https:// 地址`), { status: 400 });
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw Object.assign(new Error('后端地址只支持 http 与 https'), { status: 400 });
      }
      sub.target = parsed.toString();
    }
    if (sub.ruleType === 'redirect' && !sub.target) {
      throw Object.assign(new Error(`子规则「${sub.name}」需要填写目标地址`), { status: 400 });
    }
    if (sub.ruleType === 'static' && (!sub.target || !path.isAbsolute(sub.target))) {
      throw Object.assign(new Error(`子规则「${sub.name}」的静态目录必须是绝对路径`), { status: 400 });
    }
  }

  async create(payload) {
    const rule = this.validate({ ...payload, id: '' });
    const created = await this.store.add(rule);
    if (this.settings.get().webEnabled) await this.applyRule(created);
    return this.publicListener(this.store.get(created.id));
  }

  async update(id, payload) {
    const current = this.store.get(id);
    if (!current) return null;
    const merged = this.validate({ ...current, ...payload, id });
    const portChanged = current.port !== merged.port
      || current.listenHost !== merged.listenHost
      || current.tls !== merged.tls;
    if (portChanged) await this.detachRule(current);
    const updated = await this.store.update(id, merged);
    if (updated && this.settings.get().webEnabled) await this.applyRule(updated);
    return this.publicListener(this.store.get(id));
  }

  async remove(id) {
    const record = this.store.get(id);
    if (!record) return false;
    await this.detachRule(record);
    for (const sub of record.subrules) this.counters.delete(sub.id);
    this.blocked.delete(id);
    return this.store.remove(id);
  }

  async addSubrule(id, payload) {
    const rule = this.store.get(id);
    if (!rule) throw Object.assign(new Error('Web 服务规则不存在'), { status: 404 });
    const sub = normalizeSubrule(payload);
    this.validateSubrule(sub);
    const updated = await this.store.update(id, { subrules: [...rule.subrules, sub] });
    return this.afterSubruleChange(updated);
  }

  async updateSubrule(id, subId, payload) {
    const rule = this.store.get(id);
    if (!rule) throw Object.assign(new Error('Web 服务规则不存在'), { status: 404 });
    const index = rule.subrules.findIndex((item) => item.id === subId);
    if (index === -1) throw Object.assign(new Error('子规则不存在'), { status: 404 });
    const merged = normalizeSubrule({ ...rule.subrules[index], ...payload, id: subId });
    this.validateSubrule(merged);
    const subrules = [...rule.subrules];
    subrules[index] = merged;
    const updated = await this.store.update(id, { subrules });
    return this.afterSubruleChange(updated);
  }

  async removeSubrule(id, subId) {
    const rule = this.store.get(id);
    if (!rule) throw Object.assign(new Error('Web 服务规则不存在'), { status: 404 });
    const subrules = rule.subrules.filter((item) => item.id !== subId);
    if (subrules.length === rule.subrules.length) {
      throw Object.assign(new Error('子规则不存在'), { status: 404 });
    }
    this.counters.delete(subId);
    const updated = await this.store.update(id, { subrules });
    return this.afterSubruleChange(updated);
  }

  async afterSubruleChange(rule) {
    if (this.settings.get().webEnabled) await this.applyRule(rule);
    return this.publicListener(this.store.get(rule.id));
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
    this.blocked.clear();
    this.stats.listeners = 0;
  }

  // 重新应用所有规则：刷新证书上下文，并把之前监听失败的端口再试一次。
  async reload() {
    if (!this.settings.get().webEnabled) return this.stats;
    for (const rule of this.store.list()) {
      if (rule.enabled) await this.applyRule(rule);
    }
    return this.stats;
  }

  async reloadCertificates() {
    for (const entry of this.listeners.values()) {
      if (entry.server && entry.listener?.tls) await this.refreshContext(entry);
    }
  }

  async applyRule(rule) {
    if (!rule.enabled) {
      await this.detachRule(rule);
      return;
    }
    const key = this.listenKey(rule);
    const entry = this.listeners.get(key);
    if (entry && entry.listener?.id !== rule.id) {
      const owner = entry.listener?.name || '另一条规则';
      this.blocked.add(rule.id);
      entry.errors.set(rule.id, `端口 ${rule.port} 已被规则「${owner}」使用`);
      this.logger.error('web', `规则 ${rule.name} 未启动：端口 ${rule.port} 已被「${owner}」使用`);
      return;
    }
    if (entry) {
      entry.listener = rule;
      if (rule.tls) await this.refreshContext(entry);
      return;
    }
    this.blocked.delete(rule.id);
    const created = {
      server: null,
      listener: rule,
      errors: new Map(),
      subErrors: new Map(),
      context: null,
    };
    this.listeners.set(key, created);
    await this.startListener(rule, created);
  }

  async detachRule(rule) {
    const key = this.listenKey(rule);
    const entry = this.listeners.get(key);
    // 同端口可能同时存在一条占用方和一条被阻塞的规则，只能关闭属于自己的监听。
    if (!entry || entry.listener?.id !== rule.id) return;
    this.listeners.delete(key);
    await closeServer(entry.server);
    this.stats.listeners = this.listeners.size;
    await this.reapplyBlocked();
  }

  async reapplyBlocked() {
    for (const id of [...this.blocked]) {
      const rule = this.store.get(id);
      if (!rule || !rule.enabled) {
        this.blocked.delete(id);
        continue;
      }
      await this.applyRule(rule);
    }
  }

  async refreshContext(entry) {
    const rule = entry.listener;
    if (!rule?.certificateId) return;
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
        this.logger.error('web', `规则 ${rule.name} 监听 ${rule.listenHost}:${rule.port} 失败：${error.message}`);
        resolve();
      };
      const onListening = () => {
        server.off('error', onError);
        this.stats.listeners = this.listeners.size;
        this.logger.info('web', `规则 ${rule.name} 已监听 ${rule.port}${isTls ? '（TLS）' : ''}，子规则 ${rule.subrules.length} 条`);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(rule.port, rule.listenHost);
    });
  }

  async sniCallback(entry, servername, callback) {
    if (entry.context) return callback(null, entry.context);
    return callback(new Error(`没有可用于 ${servername || '默认'} 的证书`));
  }

  // 在监听规则的所有子规则里按域名 + 路径挑一条，命中不了再用兜底子规则。
  matchSubrule(entry, req) {
    const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
    const pathname = new URL(req.url, 'http://placeholder').pathname;
    const listener = entry.listener;
    if (!listener) return null;
    const subs = listener.subrules.filter((sub) => sub.enabled);

    const scored = [];
    for (const sub of subs) {
      const domainHit = sub.domains.length ? sub.domains.some((item) => domainMatches(item, host)) : false;
      const pathHit = pathPrefixMatches(sub.pathPrefix, pathname);
      if (!domainHit && !pathHit) continue;
      // 域名越具体、路径越长优先级越高；纯路径规则次之。
      const domainWeight = domainHit ? Math.max(...sub.domains.map((item) => item.replace(/^\*\./, '').length)) : 0;
      scored.push({ sub, domainHit, weight: domainWeight * 1000 + sub.pathPrefix.length });
    }
    if (scored.length) {
      scored.sort((a, b) => b.weight - a.weight);
      return scored[0].sub;
    }
    if (listener.defaultSubrule && listener.defaultSubrule.enabled && listener.defaultSubrule.target) {
      return listener.defaultSubrule;
    }
    return null;
  }

  clientIp(req) {
    return req.socket.remoteAddress || '';
  }

  handleRequest(entry, req, res) {
    const sub = this.matchSubrule(entry, req);
    if (!sub) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Lumen: 没有匹配的子规则');
      return;
    }
    const counter = this.countersFor(sub.id);
    counter.requests += 1;
    counter.lastRequestAt = Date.now();
    this.stats.requests += 1;

    if (sub.cors) corsHeaders(res);
    if (sub.basicAuth && !basicAuthOk(parseBasicAuth(sub.basicAuth), req.headers.authorization)) {
      res.writeHead(401, {
        'WWW-Authenticate': 'Basic realm="Lumen"',
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end('需要认证');
      return;
    }
    if (req.method === 'OPTIONS' && sub.cors) {
      res.writeHead(204);
      res.end();
      return;
    }

    if (sub.ruleType === 'redirect') {
      this.handleRedirect(sub, req, res);
      return;
    }
    if (sub.ruleType === 'static') {
      this.handleStatic(sub, req, res);
      return;
    }
    this.handleProxy(sub, req, res);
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
    fs.stat(target, (error, stat) => {
      if (error) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('文件不存在');
        return;
      }
      const filePath = stat.isDirectory() ? path.join(target, 'index.html') : target;
      fs.stat(filePath, (fileError, fileStat) => {
        if (fileError || !fileStat.isFile()) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('文件不存在');
          return;
        }
        serveStaticFile(req, res, filePath, fileStat);
      });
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
    const rule = this.matchSubrule(entry, req);
    if (!rule || rule.ruleType !== 'proxy' || !rule.websocket) {
      socket.destroy();
      return;
    }
    if (rule.basicAuth && !basicAuthOk(parseBasicAuth(rule.basicAuth), req.headers.authorization)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm="Lumen"\r\n\r\n');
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

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return null;
  let start;
  let end;
  if (rawStart === '') {
    const length = Number(rawEnd);
    if (!Number.isFinite(length) || length <= 0) return 'invalid';
    start = Math.max(0, size - length);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Number(rawEnd);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}

function serveStaticFile(req, res, filePath, stat) {
  const headers = {
    'Content-Type': guessMime(filePath),
    'Accept-Ranges': 'bytes',
    'Last-Modified': stat.mtime.toUTCString(),
  };
  const range = parseRange(req.headers.range, stat.size);
  if (range === 'invalid') {
    res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
    res.end();
    return;
  }
  if (range) {
    headers['Content-Length'] = range.end - range.start + 1;
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stat.size}`;
    res.writeHead(206, headers);
  } else {
    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
  }
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath, range ? { start: range.start, end: range.end } : undefined);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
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

module.exports = { WebProxyManager, normalizeListener, normalizeSubrule, parseBasicAuth, buildTargetUrl };
