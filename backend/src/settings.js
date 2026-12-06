const { readJson, writeJson, isPlainObject } = require('./util');

const DEFAULTS = Object.freeze({
  ddnsEnabled: true,
  ddnsIntervalSeconds: 300,
  ddnsConfirmRounds: 2,
  // 只用国内直连接口：境外探测源在透明代理下会返回代理出口地址，而不是本机真实出口。
  ipSourcesV4: [
    'https://ip.3322.net',
    'https://myip.ipip.net',
    'https://ip.3322.org',
  ],
  ipSourcesV6: [
    'https://6.ipw.cn',
    'https://speed.neu6.edu.cn/getIP.php',
  ],
  ipInterface: '',
  publicIpOverride: '',
  webEnabled: true,
  sslEnabled: true,
  sslRenewDays: 30,
  sslCheckHours: 6,
  acmeEmail: '',
  acmeDirectory: 'letsencrypt',
  acmeCustomDirectory: '',
  acmePreferredChain: '',
  acmeUseStaging: false,
  frpEnabled: true,
  logLevel: 'info',
});

const FIELDS = new Set(Object.keys(DEFAULTS));

// 旧版本的默认探测源含境外接口，透明代理下会返回代理出口地址而污染解析。
const LEGACY_IP_SOURCES = new Set([
  'https://4.ipw.cn',
  'https://ipv4.icanhazip.com',
  'https://api-ipv4.ip.sb/ip',
  'https://ifconfig.me/ip',
  'https://6.ipw.cn',
  'https://ipv6.icanhazip.com',
  'https://api-ipv6.ip.sb/ip',
]);

function isLegacyDefaultSources(list, family) {
  if (!Array.isArray(list) || !list.length) return true;
  const current = new Set(family === 4 ? DEFAULTS.ipSourcesV4 : DEFAULTS.ipSourcesV6);
  // 完全等于某个历史默认组合时，视为用户没改过，直接用新默认替换。
  return list.every((url) => LEGACY_IP_SOURCES.has(url)) && !list.some((url) => current.has(url));
}

class SettingsStore {
  constructor(dataDir) {
    this.file = `${dataDir}/settings.json`;
    this.value = { ...DEFAULTS };
  }

  async init() {
    const loaded = await readJson(this.file, null);
    if (isPlainObject(loaded)) {
      const merged = { ...DEFAULTS };
      for (const key of Object.keys(DEFAULTS)) {
        if (loaded[key] !== undefined && loaded[key] !== null) merged[key] = loaded[key];
      }
      if (isLegacyDefaultSources(merged.ipSourcesV4, 4)) merged.ipSourcesV4 = [...DEFAULTS.ipSourcesV4];
      if (isLegacyDefaultSources(merged.ipSourcesV6, 6)) merged.ipSourcesV6 = [...DEFAULTS.ipSourcesV6];
      this.value = this.normalize(merged);
    }
    return this;
  }

  normalize(input) {
    const next = { ...this.value };
    for (const key of FIELDS) {
      if (input[key] === undefined) continue;
      if (typeof DEFAULTS[key] === 'boolean') {
        next[key] = Boolean(input[key]);
      } else if (typeof DEFAULTS[key] === 'number') {
        const number = Number(input[key]);
        if (Number.isFinite(number)) next[key] = number;
      } else if (Array.isArray(DEFAULTS[key])) {
        next[key] = Array.isArray(input[key]) ? input[key].map(String).filter(Boolean) : next[key];
      } else {
        next[key] = String(input[key]);
      }
    }
    next.ddnsIntervalSeconds = Math.min(86400, Math.max(30, Number(next.ddnsIntervalSeconds) || 300));
    next.sslRenewDays = Math.min(89, Math.max(1, Number(next.sslRenewDays) || 30));
    next.sslCheckHours = Math.min(168, Math.max(1, Number(next.sslCheckHours) || 6));
    return next;
  }

  get() {
    return this.value;
  }

  async update(patch) {
    this.value = this.normalize({ ...this.value, ...(isPlainObject(patch) ? patch : {}) });
    await writeJson(this.file, this.value, 0o600);
    return this.value;
  }
}

module.exports = { SettingsStore, DEFAULTS };
