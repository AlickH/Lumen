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
  const root = {
    serverAddr: config.serverAddr,
    serverPort: Number(config.serverPort) || 7000,
    loginFailExit: false,
    user: config.user || undefined,
    auth: config.token ? { method: 'token', token: config.token } : undefined,
    transport: {
      protocol: config.protocol || 'tcp',
      poolCount: Number(config.poolCount) || undefined,
      tls: {
        enable: Boolean(config.tls),
        serverName: config.tlsServerName || undefined,
        ...(config.tlsTrustedCaFile ? { trustedCaFile: config.tlsTrustedCaFile } : {}),
      },
      ...(config.proxyUrl ? { proxyURL: config.proxyUrl } : {}),
    },
    log: { to: 'console', level: config.logLevel || 'info' },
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

function buildProxy(proxy) {
  const base = {
    name: proxy.name,
    type: proxy.type,
    transport: {
      useEncryption: Boolean(proxy.useEncryption),
      useCompression: Boolean(proxy.useCompression),
      bandwidthLimit: proxy.bandwidthLimit || undefined,
    },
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
