const crypto = require('node:crypto');
const { AppError } = require('../../errors');

const ENDPOINT = 'https://alidns.aliyuncs.com/';
const VERSION = '2015-01-09';

function percentEncode(value) {
  return encodeURIComponent(String(value))
    .replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/\+/g, '%20')
    .replace(/\*/g, '%2A')
    .replace(/%7E/g, '~');
}

function sign(params, accessKeySecret) {
  const canonical = Object.keys(params)
    .filter((key) => key !== 'Signature')
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`)
    .join('&');
  const stringToSign = `GET&${percentEncode('/')}&${percentEncode(canonical)}`;
  return crypto
    .createHmac('sha1', `${accessKeySecret}&`)
    .update(stringToSign)
    .digest('base64');
}

async function call(record, action, params = {}) {
  const accessKeyId = record.credentials.accessKeyId;
  const accessKeySecret = record.credentials.accessKeySecret;
  if (!accessKeyId || !accessKeySecret) {
    throw new AppError('阿里云需要填写 AccessKey ID 与 AccessKey Secret', { status: 400 });
  }
  const common = {
    Action: action,
    Format: 'JSON',
    Version: VERSION,
    AccessKeyId: accessKeyId,
    SignatureMethod: 'HMAC-SHA1',
    SignatureVersion: '1.0',
    SignatureNonce: crypto.randomUUID(),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ...params,
  };
  common.Signature = sign(common, accessKeySecret);
  const query = Object.keys(common)
    .map((key) => `${percentEncode(key)}=${percentEncode(common[key])}`)
    .join('&');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${ENDPOINT}?${query}`, { signal: controller.signal });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!response.ok || !data) {
      // 阿里云的签名类错误会以 XML 返回，必须把原始响应带出来才看得出原因。
      const detail = data?.Message || data?.Code || text.slice(0, 300);
      throw new AppError(`阿里云 DNS API 返回 HTTP ${response.status}：${detail}`, {
        status: 502,
        code: 'upstream',
      });
    }
    return data;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error.name === 'AbortError') throw new AppError('阿里云 DNS API 请求超时', { status: 504 });
    throw new AppError(`阿里云 DNS API 请求失败：${error.message}`, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}

function ensureOk(data, action) {
  if (data.Code) {
    throw new AppError(`阿里云 ${action} 失败：${data.Code} ${data.Message || ''}`.trim(), {
      status: 502,
      code: 'upstream',
    });
  }
  return data;
}

function recordTypeFor(type) {
  if (type === 'A' || type === 'AAAA' || type === 'CNAME' || type === 'TXT') return type;
  return 'A';
}

async function syncRecord(record, change) {
  const type = recordTypeFor(change.type);
  const list = ensureOk(
    await call(record, 'DescribeDomainRecords', {
      DomainName: record.zone,
      RRKeyWord: record.domain === record.zone ? '@' : record.domain.replace(`.${record.zone}`, ''),
      Type: type,
      PageSize: 500,
    }),
    'DescribeDomainRecords',
  );
  const relative =
    record.domain === record.zone ? '@' : record.domain.slice(0, record.domain.length - record.zone.length - 1);
  const existing = (list.DomainRecords?.Record || []).find(
    (item) => item.RR === relative && item.Type === type,
  );

  if (!existing) {
    ensureOk(
      await call(record, 'AddDomainRecord', {
        DomainName: record.zone,
        RR: relative,
        Type: type,
        Value: change.ip,
        TTL: record.ttl || 600,
      }),
      'AddDomainRecord',
    );
    return { type: change.type, changed: true, action: 'created' };
  }
  if (existing.Value === change.ip) {
    return { type: change.type, changed: false, action: 'unchanged' };
  }
  ensureOk(
    await call(record, 'UpdateDomainRecord', {
      RecordId: existing.RecordId,
      RR: relative,
      Type: type,
      Value: change.ip,
      TTL: record.ttl || 600,
    }),
    'UpdateDomainRecord',
  );
  return { type: change.type, changed: true, action: 'updated' };
}

async function deleteRecord(record, domain) {
  const relative = domain === record.zone ? '@' : domain.slice(0, domain.length - record.zone.length - 1);
  const list = ensureOk(
    await call(record, 'DescribeDomainRecords', {
      DomainName: record.zone,
      RRKeyWord: relative,
      Type: 'TXT',
      PageSize: 500,
    }),
    'DescribeDomainRecords',
  );
  for (const item of list.DomainRecords?.Record || []) {
    if (item.RR !== relative || item.Type !== 'TXT') continue;
    ensureOk(await call(record, 'DeleteDomainRecord', { RecordId: item.RecordId }), 'DeleteDomainRecord');
  }
}

module.exports = {
  id: 'aliyun',
  label: '阿里云 DNS',
  credentialFields: [
    { key: 'accessKeyId', label: 'AccessKey ID', type: 'text', required: true },
    { key: 'accessKeySecret', label: 'AccessKey Secret', type: 'password', required: true },
  ],
  supportsProxied: false,
  // 阿里云要求解析记录 TTL ≥ 600。
  minTtl: 600,
  async sync(record, changes) {
    const results = [];
    for (const change of changes) results.push(await syncRecord(record, change));
    return results;
  },
  async removeTxt(record, domain) {
    await deleteRecord(record, domain);
  },
};
