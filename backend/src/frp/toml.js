const net = require('node:net');

function tomlString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
}

function tomlValue(value) {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0';
  if (Array.isArray(value)) return `[${value.map((item) => tomlValue(item)).join(', ')}]`;
  if (value && typeof value === 'object') return tomlInlineTable(value);
  return tomlString(value);
}

function tomlInlineTable(object) {
  const entries = Object.entries(object).filter(([, value]) => isPresent(value));
  if (!entries.length) return '{}';
  return `{ ${entries.map(([key, value]) => `${key} = ${tomlValue(value)}`).join(', ')} }`;
}

function isPresent(value) {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).some((key) => isPresent(value[key]));
  return true;
}

function isTable(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isTableArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every((item) => isTable(item));
}

function partition(table) {
  const scalars = [];
  const childTables = [];
  const childArrays = [];
  for (const [key, value] of Object.entries(table)) {
    if (!isPresent(value)) continue;
    // { set: {...} } 这类只含 set 的表，摊平成 set 表，避免生成空的父表。
    if (isTable(value) && Object.keys(value).length === 1 && isTable(value.set)) {
      childTables.push([`${key}.set`, value.set]);
      continue;
    }
    if (isTableArray(value)) childArrays.push([key, value]);
    else if (isTable(value)) childTables.push([key, value]);
    else scalars.push(`${key} = ${tomlValue(value)}`);
  }
  return { scalars, childTables, childArrays };
}

function emitTable(table, path, lines, isArray) {
  const { scalars, childTables, childArrays } = partition(table);
  if (lines.length) lines.push('');
  lines.push(isArray ? `[[${path.join('.')}]]` : `[${path.join('.')}]`);
  lines.push(...scalars);
  for (const [key, value] of childTables) emitTable(value, [...path, key], lines, false);
  for (const [key, value] of childArrays) {
    for (const item of value) emitTable(item, [...path, key], lines, true);
  }
}

function dumpToml(root) {
  const { scalars, childTables, childArrays } = partition(root);
  const lines = [...scalars];
  for (const [key, value] of childTables) emitTable(value, [key], lines, false);
  for (const [key, value] of childArrays) {
    for (const item of value) emitTable(item, [key], lines, true);
  }
  return `${lines.join('\n').trim()}\n`;
}

function createFrpToml(config, { adminPort, adminUser, adminPassword, logFile, includeAdmin = true }) {
  const source = config.transport || {};
  const sourceTls = source.tls || {};
  const root = {
    clientID: config.clientId || undefined,
    serverAddr: config.serverAddr,
    serverPort: Number(config.serverPort) || 7000,
    loginFailExit: config.loginFailExit !== false,
    user: config.user || undefined,
    natHoleStunServer: config.natHoleStunServer || undefined,
    auth: config.token ? { method: 'token', token: config.token } : undefined,
    transport: {
      protocol: config.protocol || 'tcp',
      poolCount: Number(source.poolCount ?? config.poolCount) || undefined,
      tcpMux: source.tcpMux === false ? false : undefined,
      tcpMuxKeepaliveInterval: Number(source.tcpMuxKeepaliveInterval) || undefined,
      connectServerLocalIP: source.connectServerLocalIP || undefined,
      dialServerTimeout: Number(source.dialServerTimeout) || undefined,
      dialServerKeepalive: Number(source.dialServerKeepalive) || undefined,
      heartbeatInterval: Number(source.heartbeatInterval) || undefined,
      heartbeatTimeout: Number(source.heartbeatTimeout) || undefined,
      quic: config.protocol === 'quic'
        ? {
            keepalivePeriod: Number(source.quic?.keepalivePeriod) || undefined,
            maxIdleTimeout: Number(source.quic?.maxIdleTimeout) || undefined,
            maxIncomingStreams: Number(source.quic?.maxIncomingStreams) || undefined,
          }
        : undefined,
      tls: {
        enable: sourceTls.enable !== false,
        serverName: sourceTls.serverName || undefined,
        certFile: sourceTls.certFile || undefined,
        keyFile: sourceTls.keyFile || undefined,
        trustedCaFile: sourceTls.trustedCaFile || undefined,
        useSystemCa: sourceTls.useSystemCa || undefined,
        disableCustomTLSFirstByte: sourceTls.disableCustomTLSFirstByte || undefined,
      },
      ...(config.proxyUrl ? { proxyURL: config.proxyUrl } : {}),
    },
    log: {
      to: 'console',
      level: config.logLevel || 'info',
      maxDays: Number(config.log?.maxDays) || undefined,
      disablePrintColor: config.log?.disablePrintColor || undefined,
    },
    webServer: includeAdmin
      ? {
          addr: '127.0.0.1',
          port: adminPort,
          user: adminUser,
          password: adminPassword,
        }
      : undefined,
    proxies: (config.proxies || [])
      .filter((proxy) => proxy.enabled !== false && proxy.name)
      .map((proxy) => buildProxy(proxy)),
    visitors: (config.visitors || [])
      .filter((visitor) => visitor.enabled !== false && visitor.name)
      .map((visitor) => buildVisitor(visitor)),
  };
  return dumpToml(root);
}

// metadatas 写成直接键值；请求/响应头需要 set 子表。
function flatObject(items) {
  if (!Array.isArray(items) || !items.length) return undefined;
  const map = {};
  for (const item of items) {
    if (item?.name) map[item.name] = item.value ?? '';
  }
  return Object.keys(map).length ? map : undefined;
}

function headerObject(items) {
  if (!Array.isArray(items) || !items.length) return undefined;
  const set = {};
  for (const item of items) {
    if (item?.name) set[item.name] = item.value ?? '';
  }
  return Object.keys(set).length ? { set } : undefined;
}

// 只有 set 子表的表，直接展开成 set 表，避免出现空的父表。
function flattenSet(table) {
  if (!table) return undefined;
  if (Object.keys(table).length === 1 && table.set) return table.set;
  return table;
}

function healthCheckTable(check) {
  if (!check || !check.type) return undefined;
  return {
    type: check.type,
    timeoutSeconds: Number(check.timeoutSeconds) || undefined,
    maxFailed: Number(check.maxFailed) || undefined,
    intervalSeconds: Number(check.intervalSeconds) || undefined,
    path: check.type === 'http' ? (check.path || '/') : undefined,
    httpHeaders: check.type === 'http' && check.httpHeaders?.length
      ? check.httpHeaders.map((item) => ({ name: item.name, value: item.value }))
      : undefined,
  };
}

// 各代理类型共用的附加配置：负载均衡、健康检查、头部改写、元数据。
function proxyExtras(proxy) {
  return {
    loadBalancer: proxy.loadBalancerGroup
      ? { group: proxy.loadBalancerGroup, groupKey: proxy.loadBalancerGroupKey || undefined }
      : undefined,
    healthCheck: healthCheckTable(proxy.healthCheck),
    requestHeaders: headerObject(proxy.requestHeaders),
    responseHeaders: headerObject(proxy.responseHeaders),
    metadatas: flatObject(proxy.metadatas),
  };
}

function buildProxy(proxy) {
  const base = {
    name: proxy.name,
    type: proxy.type,
    transport: {
      useEncryption: Boolean(proxy.useEncryption),
      useCompression: Boolean(proxy.useCompression),
      bandwidthLimit: proxy.bandwidthLimit || undefined,
      bandwidthLimitMode: proxy.bandwidthLimit ? (proxy.bandwidthLimitMode || 'client') : undefined,
    },
    ...proxyExtras(proxy),
  };
  if (proxy.type === 'tcp' || proxy.type === 'udp') {
    return {
      ...base,
      localIP: proxy.localIP || '127.0.0.1',
      localPort: Number(proxy.localPort) || 0,
      remotePort: Number(proxy.remotePort) || 0,
    };
  }
  if (proxy.type === 'http' || proxy.type === 'https') {
    return {
      ...base,
      localIP: proxy.localIP || '127.0.0.1',
      localPort: Number(proxy.localPort) || 0,
      customDomains: proxy.customDomains || [],
      subdomain: proxy.subdomain || undefined,
      locations: proxy.locations || [],
      httpUser: proxy.httpUser || undefined,
      httpPassword: proxy.httpPassword || undefined,
      hostHeaderRewrite: proxy.hostHeaderRewrite || undefined,
    };
  }
  if (proxy.type === 'tcpmux') {
    return {
      ...base,
      localIP: proxy.localIP || '127.0.0.1',
      localPort: Number(proxy.localPort) || 0,
      customDomains: proxy.customDomains || [],
      multiplexer: 'httpconnect',
      httpUser: proxy.httpUser || undefined,
      httpPassword: proxy.httpPassword || undefined,
    };
  }
  if (proxy.type === 'stcp' || proxy.type === 'xtcp' || proxy.type === 'sudp') {
    return {
      ...base,
      secretKey: proxy.secretKey || undefined,
      localIP: proxy.localIP || '127.0.0.1',
      localPort: Number(proxy.localPort) || 0,
      allowUsers: proxy.allowUsers || [],
    };
  }
  return base;
}

function buildVisitor(visitor) {
  const base = {
    name: visitor.name,
    type: visitor.type || 'stcp',
    serverName: visitor.serverName,
    serverUser: visitor.serverUser || undefined,
    secretKey: visitor.secretKey || undefined,
    bindAddr: visitor.bindAddr || '127.0.0.1',
    bindPort: Number(visitor.bindPort) || 0,
    transport: {
      useEncryption: Boolean(visitor.useEncryption),
      useCompression: Boolean(visitor.useCompression),
    },
  };
  if (visitor.type === 'xtcp') {
    return { ...base, protocol: visitor.protocol || 'quic', keepTunnelOpen: Boolean(visitor.keepTunnelOpen) };
  }
  return base;
}

function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, host, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

module.exports = { dumpToml, createFrpToml, tomlValue, findFreePort };
