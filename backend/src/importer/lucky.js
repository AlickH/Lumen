const crypto = require('node:crypto');
const { AppError } = require('../errors');
const { normalizeSubrule } = require('../proxy/manager');

const ENDPOINTS = {
  ddns: '/api/ddnstasklist',
  ddnsCredentials: '/api/ddns/credential-sources',
  ssl: '/api/ssl',
  webservice: '/api/webservice/rules',
  frp: '/api/frp/list',
};

// 证书正文只在 /api/ssl/download 的 ZIP 里，需要单独取。
const SSL_DOWNLOAD = '/api/ssl/download?key=';

// Lucky 3.x 的登录是 challenge + RSA，凭据走 Lucky-Admin-Token 头。
async function fetchFromLucky({ baseUrl, username, password }) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!base) throw new AppError('请填写 Lucky 地址', { status: 400 });
  if (!username || !password) throw new AppError('请填写 Lucky 账号与密码', { status: 400 });

  const session = crypto.randomBytes(32).toString('hex');
  const rpc = async (path, { method = 'GET', body, token } = {}) => {
    const headers = { 'Lucky-Login-Session': session, 'Content-Type': 'application/json' };
    if (token) headers['Lucky-Admin-Token'] = token;
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30000),
    }).catch((error) => {
      throw new AppError(`无法连接 Lucky（${base}）：${error.message}`, { status: 502 });
    });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data };
  };

  const challenge = await rpc('/api/login/challenge');
  if (challenge.status !== 200 || !challenge.data?.publicKey) {
    throw new AppError('Lucky 登录 challenge 获取失败', { status: 502 });
  }
  const publicKey = challenge.data.publicKey.includes('BEGIN')
    ? challenge.data.publicKey
    : `-----BEGIN PUBLIC KEY-----\n${challenge.data.publicKey.match(/.{1,64}/g).join('\n')}\n-----END PUBLIC KEY-----`;
  const cipherText = crypto.publicEncrypt(
    { key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(JSON.stringify({
      account: username,
      password,
      twoFA: '',
      challengeId: challenge.data.challengeId,
      nonce: challenge.data.nonce,
    }), 'utf8'),
  ).toString('base64');

  const login = await rpc('/api/login', {
    method: 'POST',
    body: { challengeId: challenge.data.challengeId, cipherText },
  });
  const token = login.data?.token;
  if (!token) {
    throw new AppError(`Lucky 登录失败：${login.data?.msg || '账号或密码错误'}`, { status: 401 });
  }

  const dump = {};
  for (const [key, path] of Object.entries(ENDPOINTS)) {
    const result = await rpc(path, { token });
    dump[key] = result.status === 200 ? result.data : null;
  }

  // 逐个下载证书包，解出 PEM 与私钥供迁移使用。
  const sslList = dump.ssl?.list || [];
  dump.certFiles = {};
  for (const cert of sslList) {
    try {
      const response = await fetch(`${base}${SSL_DOWNLOAD}${encodeURIComponent(cert.Key)}`, {
        headers: { 'Lucky-Login-Session': session, 'Lucky-Admin-Token': token },
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) continue;
      const buffer = Buffer.from(await response.arrayBuffer());
      dump.certFiles[cert.Key] = { zipBase64: buffer.toString('base64') };
    } catch {
      // 单个证书取不到不应中断整体迁移。
    }
  }
  return dump;
}

function unwrap(list) {
  if (!list) return [];
  if (Array.isArray(list)) return list;
  if (Array.isArray(list.data)) return list.data;
  return [];
}

const PROVIDER_MAP = {
  alidns: 'aliyun',
  aliyun: 'aliyun',
  cloudflare: 'cloudflare',
  dnspod: 'dnspod',
  tencent: 'dnspod',
  dynv6: 'dynv6',
};

function mapProvider(name) {
  return PROVIDER_MAP[String(name || '').toLowerCase()] || null;
}

// DDNS：Lucky 一条任务可挂多条 Records，每条对应 Lumen 的一条任务。
function planDdns(dump, credentials) {
  const tasks = unwrap(dump.ddns);
  const credById = new Map(credentials.map((item) => [item.sourceKey, item]));
  const rows = [];
  for (const task of tasks) {
    const provider = mapProvider(task.DNS?.Name);
    const cred = credById.get(task.TaskKey);
    for (const record of task.Records || []) {
      const domain = record.SubDomain && record.SubDomain !== '@'
        ? `${record.SubDomain}.${record.DomainName}`
        : record.DomainName;
      const recordType = task.TaskType === 'IPv6' ? 'AAAA' : task.TaskType === 'IPv4' ? 'A' : 'A+AAAA';
      rows.push({
        source: `Lucky 任务「${task.TaskName}」/ 记录 ${domain}`,
        action: provider ? 'migrate' : 'skip',
        reason: provider ? '' : `不支持的 DNS 服务商：${task.DNS?.Name || '未填写'}`,
        payload: {
          name: task.TaskName || domain,
          enabled: task.Enable !== false,
          provider: provider || 'cloudflare',
          zone: record.DomainName,
          domain,
          recordType,
          ttl: Number(record.TTL || task.TTL) || 600,
          proxied: false,
          ipInterface: '',
          credentials: cred
            ? (provider === 'cloudflare'
              ? { token: cred.secretValue }
              : provider === 'aliyun'
                ? { accessKeyId: cred.idValue, accessKeySecret: cred.secretValue }
                : provider === 'dnspod'
                  ? { tokenId: cred.idValue, token: cred.secretValue }
                  : { token: cred.secretValue })
            : {},
        },
        missingCredentials: !cred,
      });
    }
  }
  return rows;
}

// SSL：Lucky 的 AddFrom=acme 对应 Lumen 的 ACME 证书；私钥可从 ExtParams 迁移。
function planSsl(dump, credentials) {
  const list = dump.ssl?.list || [];
  const credById = new Map(credentials.map((item) => [item.sourceKey, item]));
  return list.map((cert) => {
    const ext = cert.ExtParams || {};
    const provider = mapProvider(ext.acmeDNSServer);
    const cred = credentials.find((item) => item.idValue && item.idValue === ext.acmeDNSID);
    const domains = ext.acmeDomains?.length ? ext.acmeDomains : (cert.CertsInfo?.SANs || []).filter(Boolean);
    return {
      source: `Lucky 证书「${cert.Remark || domains[0]}」`,
      action: 'migrate',
      reason: '',
      payload: {
        name: cert.Remark || domains[0] || 'Lucky 证书',
        domains,
        source: 'acme',
        challenge: 'dns-01',
        provider: provider || '',
        zone: (domains[0] || '').replace(/^\*\./, '').split('.').slice(-2).join('.'),
        credentials: cred
          ? { accessKeyId: cred.idValue, accessKeySecret: cred.secretValue, token: cred.secretValue }
          : (provider === 'aliyun' && ext.acmeDNSID
            ? { accessKeyId: ext.acmeDNSID, accessKeySecret: ext.acmeDNSSecret }
            : {}),
        keyType: String(ext.acmeKeyType || '').includes('256') ? 'ec-256' : 'rsa-2048',
        enabled: cert.Enable !== false,
        autoRenew: true,
        notBefore: cert.CertsInfo?.NotBeforeTime ? new Date(cert.CertsInfo.NotBeforeTime.replace(' ', 'T') + '+08:00').getTime() : 0,
        notAfter: cert.CertsInfo?.NotAfterTime ? new Date(cert.CertsInfo.NotAfterTime.replace(' ', 'T') + '+08:00').getTime() : 0,
      },
      missingCredentials: !cred && !ext.acmeDNSSecret,
      certKey: cert.Key,
      zipBase64: dump.certFiles?.[cert.Key]?.zipBase64 || '',
    };
  });
}

// Web 服务：Lucky 一条规则 = Lumen 一条监听规则，其 ProxyList = 子规则。
function planWeb(dump) {
  const rules = dump.webservice?.ruleList || [];
  return rules.map((rule) => {
    // Lucky 的 Locations 是后端地址，不是路径；路径前缀在 Lucky 里体现在域名上。
    const subrules = (rule.ProxyList || []).map((sub) => ({
      name: sub.Remark || (sub.Domains || [])[0] || '子规则',
      enabled: sub.Enable !== false,
      domains: sub.Domains || [],
      pathPrefix: '/',
      target: (sub.Locations || [])[0] || '',
      ruleType: 'proxy',
      // Lucky 默认透传原始路径，不做前缀剥离。
      rewrite: false,
      preserveHost: false,
      ignoreTlsVerify: true,
      basicAuth: sub.EnableBasicAuth ? String(sub.BasicAuthUserList || '') : '',
    }));
    return {
      source: `Lucky Web 规则「${rule.RuleName || rule.ListenPort}」`,
      action: 'migrate',
      reason: '',
      payload: {
        name: rule.RuleName || `Lucky ${rule.ListenPort}`,
        enabled: rule.Enable !== false,
        listenHost: rule.ListenIP || '0.0.0.0',
        port: Number(rule.ListenPort) || 0,
        tls: Boolean(rule.EnableTLS),
        certificateId: '',
        subrules,
      },
      subruleCount: subrules.length,
    };
  });
}

// FRP：Lucky 只保存表单骨架，代理明细需要逐个取。
function planFrp(dump) {
  const list = dump.frp?.list || [];
  return list.map((item) => {
    const [host, port] = String(item.ServerAddr || '').split(':');
    return {
      source: `Lucky FRP「${item.Remark}」`,
      action: 'migrate',
      reason: `${item.ProxyCount || 0} 个代理需要单独取，本次仅迁移服务器连接`,
      payload: {
        name: item.Remark || host,
        enabled: item.Enable !== false,
        autoStart: false,
        serverAddr: host || '',
        serverPort: Number(port) || 7000,
        token: '',
        tls: true,
        proxies: [],
        visitors: [],
      },
    };
  });
}

// 兼容两种输入：fetchFromLucky 的原始数据，或带 {status,data} 的导出文件。
function unwrapEnvelope(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'data' in value && 'status' in value) {
    return value.data;
  }
  return value;
}

function buildPlan(rawDump) {
  const dump = {
    ddns: unwrapEnvelope(rawDump.ddns),
    ddnsCredentials: unwrapEnvelope(rawDump.ddnsCredentials),
    ssl: unwrapEnvelope(rawDump.ssl),
    webservice: unwrapEnvelope(rawDump.webservice),
    frp: unwrapEnvelope(rawDump.frp),
    certFiles: rawDump.certFiles || {},
  };
  const credentials = unwrap(dump.ddnsCredentials);
  return {
    ddns: planDdns(dump, credentials),
    certificates: planSsl(dump, credentials),
    web: planWeb(dump),
    frp: planFrp(dump),
  };
}

function summarize(plan) {
  const all = [...plan.ddns, ...plan.certificates, ...plan.web, ...plan.frp];
  return {
    total: all.length,
    migrate: all.filter((item) => item.action === 'migrate').length,
    skip: all.filter((item) => item.action !== 'migrate').length,
    missingCredentials: all.filter((item) => item.missingCredentials).length,
    ddns: plan.ddns.length,
    certificates: plan.certificates.length,
    web: plan.web.length,
    subrules: plan.web.reduce((sum, item) => sum + (item.subruleCount || 0), 0),
    frp: plan.frp.length,
  };
}

module.exports = { fetchFromLucky, buildPlan, summarize, mapProvider, normalizeSubrule };
