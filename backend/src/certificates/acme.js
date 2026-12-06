const acme = require('acme-client');
const { AppError } = require('../errors');
const { getProvider } = require('../ddns/providers');

const DIRECTORIES = Object.freeze({
  letsencrypt: {
    production: acme.directory.letsencrypt.production,
    staging: acme.directory.letsencrypt.staging,
  },
  zerossl: {
    production: 'https://acme.zerossl.com/v2/DV90',
    staging: 'https://acme.zerossl.com/v2/DV90',
  },
  google: {
    production: acme.directory.google.production,
    staging: acme.directory.google.staging,
  },
  buypass: {
    production: acme.directory.buypass.production,
    staging: acme.directory.buypass.staging,
  },
  custom: {
    production: '',
    staging: '',
  },
});

function resolveDirectory(settings, override) {
  const key = override || settings.acmeDirectory || 'letsencrypt';
  const entry = DIRECTORIES[key];
  if (!entry) throw new AppError(`不支持的证书颁发机构：${key}`, { status: 400 });
  if (key === 'custom') {
    if (!settings.acmeCustomDirectory) throw new AppError('自定义证书颁发机构需要填写 Directory URL', { status: 400 });
    return settings.acmeCustomDirectory;
  }
  return settings.acmeUseStaging ? entry.staging : entry.production;
}

function challengeRecordName(domain) {
  return `_acme-challenge.${domain.replace(/^\*\./, '')}`;
}

function splitDnsName(domain) {
  const parts = domain.replace(/^\*\./, '').split('.').filter(Boolean);
  return { parts, suffix2: parts.slice(-2).join('.'), suffix3: parts.slice(-3).join('.') };
}

function zoneForRecord(domain, zone) {
  if (zone && (domain === zone || domain.endsWith(`.${zone}`))) return zone;
  const { suffix2 } = splitDnsName(domain);
  return suffix2;
}

async function createDnsChallengePublisher(record, logger) {
  const provider = getProvider(record.provider);
  if (!provider) throw new AppError('DNS 验证需要先选择 DNS 服务商', { status: 400 });

  const baseRecord = (name) => ({
    domain: name,
    zone: zoneForRecord(name, record.zone),
    provider: provider.id,
    credentials: record.credentials || {},
    // 用服务商允许的最小 TTL，验证记录不需要长缓存。
    ttl: Math.max(60, Number(provider.minTtl) || 60),
    proxied: false,
  });

  return {
    async create(domain, value) {
      const name = challengeRecordName(domain);
      const target = baseRecord(name);
      logger.info('cert', `写入 DNS 验证记录 ${name} (${target.zone})`);
      await provider.sync(target, [{ type: 'TXT', ip: value }]);
      return { name, zone: target.zone };
    },
    async remove(domain) {
      const name = challengeRecordName(domain);
      if (typeof provider.removeTxt !== 'function') {
        logger.warn('cert', `${provider.label} 不支持删除 TXT 记录，请手动清理 ${name}`);
        return;
      }
      try {
        await provider.removeTxt(baseRecord(name), name);
        logger.info('cert', `已清理 DNS 验证记录 ${name}`);
      } catch (error) {
        logger.warn('cert', `清理 DNS 验证记录 ${name} 失败：${error.message}`);
      }
    },
  };
}

async function createAccountKey() {
  return acme.crypto.createPrivateEcdsaKey();
}

async function issueCertificate({ record, accountKey: providedAccountKey, logger, settings, onHttpChallenge, challengePort, dnsResolver }) {
  if (challengePort) acme.axios.defaults.acmeSettings.httpChallengePort = challengePort;
  acme.axios.defaults.acmeSettings.retryMaxAttempts = 3;
  acme.axios.defaults.acmeSettings.retryDefaultDelay = 2;
  const directoryUrl = resolveDirectory(settings, record.directory);
  const accountKey = providedAccountKey || record.accountKey || (await createAccountKey());
  const client = new acme.Client({
    directoryUrl,
    accountKey,
    ...(record.externalAccountBinding?.kid && record.externalAccountBinding?.hmacKey
      ? {
          externalAccountBinding: {
            kid: record.externalAccountBinding.kid,
            hmacKey: record.externalAccountBinding.hmacKey,
          },
        }
      : {}),
  });

  const csrOptions = { altNames: record.domains };
  const keyType = record.keyType || 'ec-256';
  const [certificateKey, csr] = keyType === 'rsa-2048'
    ? await acme.crypto.createCsr(csrOptions, await acme.crypto.createPrivateRsaKey(2048))
    : await acme.crypto.createCsr(csrOptions, await acme.crypto.createPrivateEcdsaKey());

  const cleanupCallbacks = [];
  const dnsPublisher = record.challenge === 'dns-01' ? await createDnsChallengePublisher(record, logger) : null;

  const autoOptions = {
    csr,
    email: settings.acmeEmail || undefined,
    termsOfServiceAgreed: true,
    challengePriority: record.challenge === 'http-01' ? ['http-01', 'dns-01'] : ['dns-01'],
    preferredChain: settings.acmePreferredChain || undefined,
    skipChallengeVerification: true,
    async challengeCreateFn(authz, challenge, keyAuthorization) {
      const domain = authz.identifier.value;
      logger.info('cert', `${domain} 使用 ${challenge.type} 验证`);
      if (challenge.type === 'dns-01') {
        if (!dnsPublisher) throw new AppError('DNS 验证缺少服务商配置', { status: 400 });
        const created = await dnsPublisher.create(domain, keyAuthorization);
        cleanupCallbacks.push(() => dnsPublisher.remove(domain));
        await waitForTxt(created.name, keyAuthorization, logger, dnsResolver);
        return;
      }
      if (!onHttpChallenge) throw new AppError('HTTP 验证暂不可用', { status: 400 });
      const remove = await onHttpChallenge(domain, challenge.token, keyAuthorization, challengePort);
      cleanupCallbacks.push(remove);
    },
    async challengeRemoveFn(authz, challenge) {
      const callback = cleanupCallbacks.pop();
      if (callback) await callback();
    },
  };

  try {
    logger.info('cert', `开始为 ${record.domains.join(', ')} 申请证书（${directoryUrl}）`);
    const certificate = await client.auto(autoOptions);
    return { certificatePem: certificate.toString(), keyPem: certificateKey.toString() };
  } catch (error) {
    const message = error?.message || String(error);
    throw new AppError(`证书签发失败：${message}`, {
      status: 502,
      code: 'acme',
      details: message.slice(0, 600),
    });
  } finally {
    for (const callback of cleanupCallbacks) {
      try {
        await callback();
      } catch {
        // Cleanup failures must not mask the original error.
      }
    }
  }
}

async function waitForTxt(name, value, logger, resolver, { attempts = 20, intervalMs = 3000 } = {}) {
  const dns = resolver || require('node:dns').promises;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const rows = await dns.resolveTxt(name.replace(/^\*\./, ''));
      const flat = rows.map((row) => row.join(''));
      if (flat.includes(value)) {
        logger.info('cert', `${name} 的 TXT 记录已生效`);
        return;
      }
    } catch {
      // Not yet resolvable.
    }
    if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  logger.warn('cert', `${name} 的 TXT 记录在等待期内未在本地解析到，继续提交验证`);
}

module.exports = { issueCertificate, createAccountKey, resolveDirectory, DIRECTORIES, challengeRecordName, zoneForRecord };
