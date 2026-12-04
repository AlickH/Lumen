const cloudflare = require('./cloudflare');
const aliyun = require('./aliyun');
const dnspod = require('./dnspod');
const dynv6 = require('./dynv6');
const callback = require('./callback');

const PROVIDERS = Object.freeze({
  cloudflare,
  aliyun,
  dnspod,
  dynv6,
  callback,
});

function listProviders() {
  return Object.values(PROVIDERS).map((provider) => ({
    id: provider.id,
    label: provider.label,
    credentialFields: provider.credentialFields,
    supportsProxied: provider.supportsProxied,
  }));
}

function getProvider(id) {
  return PROVIDERS[id] || null;
}

module.exports = { PROVIDERS, listProviders, getProvider };
