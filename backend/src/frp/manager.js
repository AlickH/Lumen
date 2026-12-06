const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { JsonCollection } = require('../store');
const { cleanText, cleanMultiline, ensureDir, isPlainObject } = require('../util');
const { createFrpToml, findFreePort } = require('./toml');
const { AppError } = require('../errors');

const PROXY_TYPES = ['tcp', 'udp', 'http', 'https', 'tcpmux', 'stcp', 'xtcp', 'sudp'];
const LOG_LIMIT = 400;

function normalizeProxy(input) {
  return {
    id: cleanText(input.id, 40) || randomIdProxy(),
    name: cleanText(input.name, 60),
    type: PROXY_TYPES.includes(input.type) ? input.type : 'tcp',
    enabled: input.enabled !== false,
    localIP: cleanText(input.localIP, 60) || '127.0.0.1',
    localPort: Number(input.localPort) || 0,
    remotePort: Number(input.remotePort) || 0,
    customDomains: Array.isArray(input.customDomains) ? input.customDomains.map((item) => cleanText(item, 253)) : [],
    subdomain: cleanText(input.subdomain, 60),
    locations: Array.isArray(input.locations) ? input.locations.map((item) => cleanText(item, 120)) : [],
    httpUser: cleanText(input.httpUser, 60),
    httpPassword: cleanText(input.httpPassword, 120),
    hostHeaderRewrite: cleanText(input.hostHeaderRewrite, 120),
    secretKey: cleanText(input.secretKey, 120),
    allowUsers: Array.isArray(input.allowUsers) ? input.allowUsers.map((item) => cleanText(item, 60)) : [],
    useEncryption: Boolean(input.useEncryption),
    useCompression: Boolean(input.useCompression),
    bandwidthLimit: cleanText(input.bandwidthLimit, 32),
    bandwidthLimitMode: input.bandwidthLimitMode === 'server' ? 'server' : 'client',
    loadBalancerGroup: cleanText(input.loadBalancerGroup, 60),
    loadBalancerGroupKey: cleanText(input.loadBalancerGroupKey, 120),
    healthCheck: normalizeHealthCheck(input.healthCheck),
    requestHeaders: normalizeHeaderList(input.requestHeaders),
    responseHeaders: normalizeHeaderList(input.responseHeaders),
    metadatas: normalizeHeaderList(input.metadatas),
  };
}

function normalizeHeaderList(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => ({ name: cleanText(item?.name, 100), value: cleanText(item?.value, 200) }))
    .filter((item) => item.name);
}

function normalizeVisitor(input) {
  return {
    id: cleanText(input.id, 40) || randomIdProxy(),
    name: cleanText(input.name, 60),
    type: ['stcp', 'xtcp', 'sudp'].includes(input.type) ? input.type : 'stcp',
    enabled: input.enabled !== false,
    serverName: cleanText(input.serverName, 60),
    serverUser: cleanText(input.serverUser, 60),
    secretKey: cleanText(input.secretKey, 120),
    bindAddr: cleanText(input.bindAddr, 60) || '127.0.0.1',
    bindPort: Number(input.bindPort) || 0,
    useEncryption: Boolean(input.useEncryption),
    useCompression: Boolean(input.useCompression),
    protocol: input.protocol === 'kcp' ? 'kcp' : 'quic',
    keepTunnelOpen: Boolean(input.keepTunnelOpen),
  };
}

function randomIdProxy() {
  return `frp_${randomBytes(6).toString('hex')}`;
}

function normalizeTransport(input) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    poolCount: Number(source.poolCount) || 0,
    tcpMux: source.tcpMux !== false,
    tcpMuxKeepaliveInterval: Number(source.tcpMuxKeepaliveInterval) || 30,
    connectServerLocalIP: cleanText(source.connectServerLocalIP, 60),
    dialServerTimeout: Number(source.dialServerTimeout) || 10,
    dialServerKeepalive: Number(source.dialServerKeepalive) || 7200,
    heartbeatInterval: Number(source.heartbeatInterval) || 30,
    heartbeatTimeout: Number(source.heartbeatTimeout) || 90,
    quic: {
      keepalivePeriod: Number(source.quic?.keepalivePeriod) || 10,
      maxIdleTimeout: Number(source.quic?.maxIdleTimeout) || 30,
      maxIncomingStreams: Number(source.quic?.maxIncomingStreams) || 100000,
    },
    tls: {
      enable: source.tls?.enable !== false,
      certFile: cleanText(source.tls?.certFile, 400),
      keyFile: cleanText(source.tls?.keyFile, 400),
      trustedCaFile: cleanText(source.tls?.trustedCaFile, 400),
      serverName: cleanText(source.tls?.serverName, 253),
      useSystemCa: Boolean(source.tls?.useSystemCa),
      disableCustomTLSFirstByte: Boolean(source.tls?.disableCustomTLSFirstByte),
    },
  };
}

function normalizeHealthCheck(input) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    type: ['tcp', 'http'].includes(source.type) ? source.type : '',
    timeoutSeconds: Number(source.timeoutSeconds) || 3,
    maxFailed: Number(source.maxFailed) || 3,
    intervalSeconds: Number(source.intervalSeconds) || 10,
    path: cleanText(source.path, 200),
    httpHeaders: Array.isArray(source.httpHeaders)
      ? source.httpHeaders
        .map((item) => ({ name: cleanText(item?.name, 100), value: cleanText(item?.value, 200) }))
        .filter((item) => item.name)
      : [],
  };
}

function normalizeInstance(input) {
  const proxies = Array.isArray(input.proxies) ? input.proxies.map(normalizeProxy) : [];
  const visitors = Array.isArray(input.visitors) ? input.visitors.map(normalizeVisitor) : [];
  const instance = {
    id: cleanText(input.id, 40) || `frp_${randomBytes(6).toString('hex')}`,
    name: cleanText(input.name, 60),
    enabled: input.enabled !== false,
    autoStart: input.autoStart !== false,
    serverAddr: cleanText(input.serverAddr, 253),
    serverPort: Number(input.serverPort) || 7000,
    user: cleanText(input.user, 60),
    token: cleanText(input.token, 200),
    protocol: ['tcp', 'kcp', 'quic', 'websocket', 'wss'].includes(input.protocol) ? input.protocol : 'tcp',
    proxyUrl: cleanText(input.proxyUrl, 200),
    logLevel: ['trace', 'debug', 'info', 'warn', 'error'].includes(input.logLevel) ? input.logLevel : 'info',
    adminPort: Number(input.adminPort) || 0,
    adminUser: cleanText(input.adminUser, 60) || 'lumen',
    adminPassword: cleanText(input.adminPassword, 120) || randomBytes(8).toString('hex'),
    clientId: cleanText(input.clientId, 100),
    loginFailExit: input.loginFailExit !== false,
    natHoleStunServer: cleanText(input.natHoleStunServer, 200) || 'stun.easyvoip.com:3478',
    transport: normalizeTransport(input.transport),
    log: {
      maxDays: Number(input.log?.maxDays) || 3,
      disablePrintColor: Boolean(input.log?.disablePrintColor),
    },
    proxies,
    visitors,
    status: ['stopped', 'starting', 'running', 'error'].includes(input.status) ? input.status : 'stopped',
    lastError: cleanText(input.lastError, 600),
    startedAt: Number(input.startedAt) || 0,
  };
  if (instance.enabled === false) instance.autoStart = false;
  return instance;
}

class FrpManager {
  constructor({ dataDir, logger, settings, frpcBin }) {
    this.dataDir = dataDir;
    this.logger = logger;
    this.settings = settings;
    this.frpcBin = frpcBin;
    this.store = new JsonCollection({ file: `${dataDir}/frp.json`, normalize: normalizeInstance });
    this.processes = new Map();
    this.statusCache = new Map();
    this.logCache = new Map();
    this.installChecker = null;
    this.checkTimer = null;
  }

  async init() {
    this.instanceDir = path.join(this.dataDir, 'frp', 'instances');
    await ensureDir(this.instanceDir);
    await this.store.init();
    return this;
  }

  runtimeFor(id) {
    if (!this.processes.has(id)) {
      this.processes.set(id, { child: null, logs: [], status: null });
    }
    return this.processes.get(id);
  }

  configPathFor(id) {
    return path.join(this.instanceDir, `${id}.toml`);
  }

  logPathFor(id) {
    return path.join(this.instanceDir, `${id}.log`);
  }

  list() {
    return this.store.list().map((instance) => this.publicInstance(instance));
  }

  publicInstance(instance) {
    const runtime = this.runtimeFor(instance.id);
    const running = Boolean(runtime.child && runtime.child.exitCode === null);
    return {
      ...instance,
      status: running ? 'running' : instance.status === 'starting' ? 'stopped' : instance.status,
      running,
      pid: runtime.child?.pid || null,
      proxies: instance.proxies.map((proxy) => ({
        ...proxy,
        status: this.statusFor(instance.id, proxy),
      })),
    };
  }

  statusFor(id, proxy) {
    const status = this.statusCache.get(id);
    if (!status) return null;
    const items = status[proxy.type];
    if (!Array.isArray(items)) return null;
    return items.find((item) => item.name === proxy.name) || null;
  }

  get(id) {
    return this.store.get(id);
  }

  getPublic(id) {
    const instance = this.store.get(id);
    return instance ? this.publicInstance(instance) : null;
  }

  async create(payload) {
    const instance = this.validate({ ...payload, id: '' });
    const created = await this.store.add(instance);
    if (created.enabled && created.autoStart && this.settings.get().frpEnabled) {
      await this.start(created.id);
    }
    return this.getPublic(created.id);
  }

  // 只有连线参数变化才需要重启 frpc；仅增删服务时代价更小的热重载即可。
  async update(id, payload) {
    const current = this.store.get(id);
    if (!current) return null;
    const merged = this.validate({ ...current, ...payload, id });
    const runtime = this.runtimeFor(id);
    const wasRunning = Boolean(runtime.child && runtime.child.exitCode === null);
    const updated = await this.store.update(id, merged);
    if (!updated.enabled) {
      if (wasRunning) await this.stop(id);
      return this.getPublic(id);
    }
    if (!wasRunning) return this.getPublic(id);

    if (!this.connectionChanged(current, updated)) {
      try {
        await this.reload(id);
        return this.getPublic(id);
      } catch (error) {
        this.logger.warn('frp', `${updated.name} 热重载失败，改为重启：${error.message}`);
      }
    }
    await this.stop(id);
    await this.start(id);
    return this.getPublic(id);
  }

  // 只有连接相关参数的改动才需要重启 frpc；代理增删由热重载处理。
  connectionChanged(before, after) {
    const keys = ['serverAddr', 'serverPort', 'user', 'token', 'protocol', 'proxyUrl', 'enabled'];
    if (keys.some((key) => before[key] !== after[key])) return true;
    return JSON.stringify(before.transport || {}) !== JSON.stringify(after.transport || {});
  }

  async addProxy(id, payload) {
    const instance = this.store.get(id);
    if (!instance) throw new AppError('FRP 实例不存在', { status: 404 });
    const proxy = normalizeProxy(payload);
    if (!proxy.name) throw new AppError('代理规则需要填写名称', { status: 400 });
    if (instance.proxies.some((item) => item.name === proxy.name)) {
      throw new AppError(`代理名称重复：${proxy.name}`, { status: 409, code: 'conflict' });
    }
    const updated = await this.store.update(id, { proxies: [...instance.proxies, proxy] });
    return this.afterProxyChange(updated);
  }

  async updateProxy(id, proxyId, payload) {
    const instance = this.store.get(id);
    if (!instance) throw new AppError('FRP 实例不存在', { status: 404 });
    const index = instance.proxies.findIndex((item) => item.id === proxyId);
    if (index === -1) throw new AppError('代理规则不存在', { status: 404 });
    const merged = normalizeProxy({ ...instance.proxies[index], ...payload, id: proxyId });
    if (instance.proxies.some((item, i) => i !== index && item.name === merged.name)) {
      throw new AppError(`代理名称重复：${merged.name}`, { status: 409, code: 'conflict' });
    }
    const proxies = [...instance.proxies];
    proxies[index] = merged;
    const updated = await this.store.update(id, { proxies });
    return this.afterProxyChange(updated);
  }

  async removeProxy(id, proxyId) {
    const instance = this.store.get(id);
    if (!instance) throw new AppError('FRP 实例不存在', { status: 404 });
    const proxies = instance.proxies.filter((item) => item.id !== proxyId);
    if (proxies.length === instance.proxies.length) throw new AppError('代理规则不存在', { status: 404 });
    const updated = await this.store.update(id, { proxies });
    return this.afterProxyChange(updated);
  }

  async addVisitor(id, payload) {
    const instance = this.store.get(id);
    if (!instance) throw new AppError('FRP 实例不存在', { status: 404 });
    const visitor = normalizeVisitor(payload);
    if (!visitor.name) throw new AppError('访问者需要填写名称', { status: 400 });
    if (instance.visitors.some((item) => item.name === visitor.name)) {
      throw new AppError(`访问者名称重复：${visitor.name}`, { status: 409, code: 'conflict' });
    }
    const updated = await this.store.update(id, { visitors: [...instance.visitors, visitor] });
    return this.afterProxyChange(updated);
  }

  async updateVisitor(id, visitorId, payload) {
    const instance = this.store.get(id);
    if (!instance) throw new AppError('FRP 实例不存在', { status: 404 });
    const index = instance.visitors.findIndex((item) => item.id === visitorId);
    if (index === -1) throw new AppError('访问者不存在', { status: 404 });
    const merged = normalizeVisitor({ ...instance.visitors[index], ...payload, id: visitorId });
    if (instance.visitors.some((item, i) => i !== index && item.name === merged.name)) {
      throw new AppError(`访问者名称重复：${merged.name}`, { status: 409, code: 'conflict' });
    }
    const visitors = [...instance.visitors];
    visitors[index] = merged;
    const updated = await this.store.update(id, { visitors });
    return this.afterProxyChange(updated);
  }

  async removeVisitor(id, visitorId) {
    const instance = this.store.get(id);
    if (!instance) throw new AppError('FRP 实例不存在', { status: 404 });
    const visitors = instance.visitors.filter((item) => item.id !== visitorId);
    if (visitors.length === instance.visitors.length) throw new AppError('访问者不存在', { status: 404 });
    const updated = await this.store.update(id, { visitors });
    return this.afterProxyChange(updated);
  }

  async afterProxyChange(instance) {
    const runtime = this.runtimeFor(instance.id);
    const running = Boolean(runtime.child && runtime.child.exitCode === null);
    if (!running) return this.getPublic(instance.id);
    try {
      await this.reload(instance.id);
    } catch (error) {
      this.logger.warn('frp', `${instance.name} 热重载失败，改为重启：${error.message}`);
      await this.stop(instance.id);
      await this.start(instance.id);
    }
    // frpc 重新建立服务需要一点时间，轮询到状态稳定或有结果再返回，避免界面短暂显示空白。
    await this.awaitProxyStatus(instance.id, instance.proxies.length + instance.visitors.length, 6000);
    return this.getPublic(instance.id);
  }

  async awaitProxyStatus(id, expected, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      const status = await this.refreshStatus(id);
      if (status) {
        last = status;
        const entries = Object.values(status).flat();
        if (entries.length >= expected) return status;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return last;
  }

  async remove(id) {
    await this.stop(id);
    await fs.rm(this.configPathFor(id), { force: true });
    await fs.rm(this.logPathFor(id), { force: true });
    this.statusCache.delete(id);
    return this.store.remove(id);
  }

  validate(input) {
    const instance = normalizeInstance(input);
    if (!instance.name) instance.name = instance.serverAddr || 'FRP 实例';
    if (!instance.serverAddr) throw new AppError('请填写 FRP 服务器地址', { status: 400 });
    if (!instance.serverPort || instance.serverPort < 1 || instance.serverPort > 65535) {
      throw new AppError('FRP 服务端端口必须是 1-65535', { status: 400 });
    }
    const names = new Set();
    for (const proxy of instance.proxies) {
      if (!proxy.name) throw new AppError('代理规则需要填写名称', { status: 400 });
      if (names.has(proxy.name)) throw new AppError(`代理名称重复：${proxy.name}`, { status: 400 });
      names.add(proxy.name);
      if (['tcp', 'udp', 'http', 'https', 'tcpmux', 'stcp', 'xtcp', 'sudp'].includes(proxy.type)) {
        if (!proxy.localPort) throw new AppError(`代理 ${proxy.name} 需要填写本地端口`, { status: 400 });
      }
      if ((proxy.type === 'tcp' || proxy.type === 'udp') && !proxy.remotePort) {
        throw new AppError(`代理 ${proxy.name} 需要填写远程端口`, { status: 400 });
      }
      if ((proxy.type === 'http' || proxy.type === 'https' || proxy.type === 'tcpmux') && !proxy.customDomains.length && !proxy.subdomain) {
        throw new AppError(`代理 ${proxy.name} 需要填写自定义域名或子域名`, { status: 400 });
      }
      if (['stcp', 'xtcp', 'sudp'].includes(proxy.type) && !proxy.secretKey) {
        throw new AppError(`代理 ${proxy.name} 需要填写 SecretKey`, { status: 400 });
      }
    }
    const visitorNames = new Set();
    for (const visitor of instance.visitors) {
      if (!visitor.name) throw new AppError('访问者需要填写名称', { status: 400 });
      if (visitorNames.has(visitor.name)) throw new AppError(`访问者名称重复：${visitor.name}`, { status: 400 });
      visitorNames.add(visitor.name);
      if (!visitor.serverName) throw new AppError(`访问者 ${visitor.name} 需要填写服务器名称`, { status: 400 });
      if (!visitor.secretKey) throw new AppError(`访问者 ${visitor.name} 需要填写 SecretKey`, { status: 400 });
      if (!visitor.bindPort) throw new AppError(`访问者 ${visitor.name} 需要填写本地绑定端口`, { status: 400 });
    }
    return instance;
  }

  async start(id) {
    const instance = this.store.get(id);
    if (!instance) throw new AppError('FRP 实例不存在', { status: 404 });
    if (!this.settings.get().frpEnabled) throw new AppError('FRP 服务未启用', { status: 400 });
    const runtime = this.runtimeFor(id);
    if (runtime.child && runtime.child.exitCode === null) return this.getPublic(id);

    if (!instance.adminPort) {
      instance.adminPort = await findFreePort();
      await this.store.update(id, { adminPort: instance.adminPort });
    }

    const configPath = this.configPathFor(id);
    const logPath = this.logPathFor(id);
    const toml = createFrpToml(instance, {
      adminPort: instance.adminPort,
      adminUser: instance.adminUser,
      adminPassword: instance.adminPassword,
      logFile: logPath,
    });
    await fs.writeFile(configPath, toml, { mode: 0o600 });

    const verify = await this.verifyConfig(configPath);
    if (!verify.ok) {
      await this.store.update(id, { status: 'error', lastError: verify.message });
      throw new AppError(`FRP 配置校验失败：${verify.message}`, { status: 400 });
    }

    await this.store.update(id, { status: 'starting', lastError: '' });
    const child = spawn(this.frpcBin, ['-c', configPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    runtime.child = child;
    runtime.logs = [];
    this.pushLog(runtime, 'info', `启动 frpc（PID ${child.pid}）`);
    child.stdout.on('data', (chunk) => this.appendLog(runtime, chunk.toString()));
    child.stderr.on('data', (chunk) => this.appendLog(runtime, chunk.toString()));
    child.on('exit', (code, signal) => {
      this.pushLog(runtime, code === 0 ? 'info' : 'error', `frpc 退出（code=${code ?? '-'} signal=${signal ?? '-'}）`);
      runtime.child = null;
      this.statusCache.delete(id);
      void this.store.update(id, {
        status: code === 0 ? 'stopped' : 'error',
        lastError: code === 0 ? '' : `frpc 进程退出，退出码 ${code}`,
        startedAt: 0,
      });
      this.logger.warn('frp', `${instance.name} 的 frpc 已退出（code=${code}）`);
    });
    child.on('error', (error) => {
      this.pushLog(runtime, 'error', `frpc 启动失败：${error.message}`);
      void this.store.update(id, { status: 'error', lastError: error.message });
    });

    await this.store.update(id, { status: 'running', startedAt: Date.now() });
    await waitForAdmin(instance.adminPort, instance.adminUser, instance.adminPassword, 8000);
    void this.refreshStatus(id);
    this.ensureStatusLoop();
    return this.getPublic(id);
  }

  async verifyConfig(configPath) {
    return new Promise((resolve) => {
      const child = spawn(this.frpcBin, ['verify', '-c', configPath], { stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        output += chunk.toString();
      });
      child.on('error', (error) => resolve({ ok: false, message: error.message }));
      child.on('exit', (code) => {
        resolve(code === 0 ? { ok: true, message: output.trim() } : { ok: false, message: lastLine(output) });
      });
    });
  }

  async stop(id) {
    const runtime = this.runtimeFor(id);
    const child = runtime.child;
    if (!child) {
      await this.store.update(id, { status: 'stopped', startedAt: 0 });
      return this.getPublic(id);
    }
    await new Promise((resolve) => {
      child.once('exit', () => resolve());
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
        resolve();
      }, 4000).unref?.();
    });
    runtime.child = null;
    this.statusCache.delete(id);
    await this.store.update(id, { status: 'stopped', startedAt: 0 });
    return this.getPublic(id);
  }

  async restart(id) {
    await this.stop(id);
    return this.start(id);
  }

  ensureStatusLoop() {
    if (this.checkTimer) return;
    this.checkTimer = setInterval(() => {
      for (const [id, runtime] of this.processes) {
        if (runtime.child && runtime.child.exitCode === null) void this.refreshStatus(id);
      }
    }, 5000);
    this.checkTimer.unref?.();
  }

  async refreshStatus(id) {
    const instance = this.store.get(id);
    const runtime = this.runtimeFor(id);
    if (!instance || !runtime.child || !instance.adminPort) return null;
    try {
      const auth = Buffer.from(`${instance.adminUser}:${instance.adminPassword}`).toString('base64');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const response = await fetch(`http://127.0.0.1:${instance.adminPort}/api/status`, {
        headers: { Authorization: `Basic ${auth}` },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!response.ok) return null;
      const data = await response.json();
      this.statusCache.set(id, data);
      return data;
    } catch {
      return null;
    }
  }

  async reload(id) {
    const instance = this.store.get(id);
    if (!instance) throw new AppError('FRP 实例不存在', { status: 404 });
    const runtime = this.runtimeFor(id);
    if (!runtime.child) throw new AppError('FRP 实例未运行', { status: 400 });
    const configPath = this.configPathFor(id);
    const toml = createFrpToml(instance, {
      adminPort: instance.adminPort,
      adminUser: instance.adminUser,
      adminPassword: instance.adminPassword,
      logFile: this.logPathFor(id),
    });
    await fs.writeFile(configPath, toml, { mode: 0o600 });
    const verify = await this.verifyConfig(configPath);
    if (!verify.ok) throw new AppError(`FRP 配置校验失败：${verify.message}`, { status: 400 });
    const auth = Buffer.from(`${instance.adminUser}:${instance.adminPassword}`).toString('base64');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const response = await fetch(`http://127.0.0.1:${instance.adminPort}/api/reload`, {
        method: 'GET',
        headers: { Authorization: `Basic ${auth}` },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.logger.info('frp', `${instance.name} 配置已热重载`);
      return this.getPublic(id);
    } catch (error) {
      throw new AppError(`热重载失败：${error.message}`, { status: 502 });
    } finally {
      clearTimeout(timer);
    }
  }

  renderConfig(id) {
    const instance = this.store.get(id);
    if (!instance) return null;
    return createFrpToml(instance, {
      adminPort: instance.adminPort || 0,
      adminUser: instance.adminUser,
      adminPassword: instance.adminPassword,
      logFile: this.logPathFor(id),
    });
  }

  logs(id) {
    const runtime = this.runtimeFor(id);
    return runtime.logs.slice(-LOG_LIMIT);
  }

  appendLog(runtime, text) {
    for (const line of String(text).split('\n')) {
      const clean = stripAnsi(line).trim();
      if (clean) this.pushLog(runtime, 'info', clean);
    }
  }

  pushLog(runtime, level, message) {
    runtime.logs.push({ time: Date.now(), level, message });
    if (runtime.logs.length > LOG_LIMIT) runtime.logs.splice(0, runtime.logs.length - LOG_LIMIT);
  }

  async autoStartAll() {
    if (!this.settings.get().frpEnabled) return;
    for (const instance of this.store.list()) {
      if (!instance.enabled || !instance.autoStart) continue;
      try {
        await this.start(instance.id);
      } catch (error) {
        this.logger.error('frp', `${instance.name} 自动启动失败：${error.message}`);
      }
    }
    this.ensureStatusLoop();
  }

  async stopAll() {
    if (this.checkTimer) {
      clearInterval(this.checkTimer);
      this.checkTimer = null;
    }
    for (const [id, runtime] of this.processes) {
      if (runtime.child) await this.stop(id);
    }
  }

  async version() {
    return new Promise((resolve) => {
      const child = spawn(this.frpcBin, ['-v'], { stdio: ['ignore', 'pipe', 'ignore'] });
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk.toString();
      });
      child.on('error', (error) => resolve({ ok: false, version: '', message: error.message }));
      child.on('exit', (code) => resolve({ ok: code === 0, version: output.trim(), message: '' }));
    });
  }
}

function stripAnsi(text) {
  return String(text).replace(/\u001b\[[0-9;]*m/g, '');
}

function lastLine(text) {
  const lines = String(text || '')
    .split('\n')
    .map((line) => stripAnsi(line).trim())
    .filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '未知错误';
}

async function waitForAdmin(port, user, password, timeoutMs) {
  const auth = Buffer.from(`${user}:${password}`).toString('base64');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      const response = await fetch(`http://127.0.0.1:${port}/api/status`, {
        headers: { Authorization: `Basic ${auth}` },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (response.ok) return true;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return false;
}

module.exports = { FrpManager, normalizeInstance, normalizeProxy, normalizeVisitor, PROXY_TYPES };
