const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SettingsStore } = require('./settings');
const { CredentialStore } = require('./credentials');
const { DdnsManager } = require('./ddns/manager');
const { CertificateManager } = require('./certificates/manager');
const { WebProxyManager } = require('./proxy/manager');
const { FrpManager } = require('./frp/manager');
const { listProviders } = require('./ddns/providers');
const { detectPublicIp } = require('./ddns/ip-source');
const { AppError } = require('./errors');

class LumenService {
  constructor({ env, logger }) {
    this.env = env;
    this.logger = logger;
    this.dataDir = env.dataDir;
    this.settings = new SettingsStore(this.dataDir);
    this.credentials = new CredentialStore({ dataDir: this.dataDir });
    this.certificates = new CertificateManager({
      dataDir: this.dataDir,
      logger,
      settings: this.settings,
      credentials: this.credentials,
      onChanged: () => {
        void this.reloadProxyCertificates();
      },
      findUsers: (certificateId) =>
        this.proxy
          .list()
          .filter((rule) => rule.certificateId === certificateId)
          .map((rule) => rule.name),
    });
    this.ddns = new DdnsManager({
      dataDir: this.dataDir,
      logger,
      settings: this.settings,
      credentials: this.credentials,
    });
    this.proxy = new WebProxyManager({
      dataDir: this.dataDir,
      logger,
      settings: this.settings,
      certificates: this.certificates,
    });
    this.frp = new FrpManager({
      dataDir: this.dataDir,
      logger,
      settings: this.settings,
      frpcBin: env.frpcBin,
    });
    this.startedAt = Date.now();
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    await this.settings.init();
    await this.credentials.init();
    await this.certificates.init();
    await this.ddns.init();

    // 老数据里凭据内嵌在每条任务上，抽成共享凭据，避免同一组密钥重复 N 份。
    await this.credentials.migrateEmbedded(this.ddns.store);

    await this.proxy.init();
    await this.frp.init();

    if (this.settings.get().webEnabled) await this.proxy.start();
    this.ddns.scheduleNext();
    this.certificates.schedule();
    if (this.settings.get().frpEnabled) void this.frp.autoStartAll();
    return this;
  }

  runtimeInfo() {
    return {
      platform: `${os.platform()} ${os.release()}`,
      arch: process.arch,
      node: process.version,
      hostname: os.hostname(),
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
    };
  }

  async getStatus() {
    const settings = this.settings.get();
    const ddns = this.ddns.list();
    const certificates = this.certificates.list();
    const webRules = this.proxy.list();
    const frpInstances = this.frp.list();
    return {
      app: { version: this.env.version, packaged: this.env.packaged },
      runtime: this.runtimeInfo(),
      settings,
      summary: {
        ddnsTotal: ddns.length,
        ddnsError: ddns.filter((item) => item.lastResult === 'error').length,
        certificates: certificates.length,
        certificatesExpiring: certificates.filter((item) => ['expiring', 'expired', 'error'].includes(item.effectiveStatus)).length,
        webRules: webRules.length,
        webActive: webRules.filter((item) => item.active).length,
        frpInstances: frpInstances.length,
        frpRunning: frpInstances.filter((item) => item.running).length,
      },
      proxyStats: this.proxy.stats,
      lastErrors: this.logger.list({ since: 0, limit: 50 }).filter((entry) => entry.level === 'error').slice(-5),
    };
  }

  async updateSettings(patch) {
    const previous = { ...this.settings.get() };
    const next = await this.settings.update(patch);
    if (previous.webEnabled !== next.webEnabled) {
      if (next.webEnabled) await this.proxy.start();
      else await this.proxy.stop();
    }
    if (previous.sslRenewDays !== next.sslRenewDays || previous.sslCheckHours !== next.sslCheckHours) {
      this.certificates.schedule();
    }
    if (previous.ddnsIntervalSeconds !== next.ddnsIntervalSeconds || previous.ddnsEnabled !== next.ddnsEnabled) {
      this.ddns.scheduleNext();
    }
    if (!next.frpEnabled && previous.frpEnabled) await this.frp.stopAll();
    return next;
  }

  // options 为空时用全局设置；传入时按指定方式试取，供「执行并预览」使用。
  async detectIp(family, options = {}) {
    const settings = this.settings.get();
    const sources = family === 6 ? settings.ipSourcesV6 : settings.ipSourcesV4;
    return detectPublicIp({
      family: family === 6 ? 6 : 4,
      mode: options.mode || 'sources',
      sources,
      interfaceName: options.interface || settings.ipInterface,
      command: options.command || '',
      router: options.router,
      override: family === 6 ? '' : settings.publicIpOverride,
    });
  }

  async reloadProxyCertificates() {
    try {
      await this.proxy.reloadCertificates();
    } catch (error) {
      this.logger.error('web', `重新加载证书失败：${error.message}`);
    }
  }

  listDdnsProviders() {
    return listProviders();
  }

  async exportBackup() {
    return {
      version: 1,
      exportedAt: Date.now(),
      settings: this.settings.get(),
      credentials: this.credentials.store.list(),
      ddns: this.ddns.store.list(),
      certificates: this.certificates.store.list().map(({ certificatePem, keyPem, ...rest }) => rest),
      webRules: this.proxy.store.list(),
      frp: this.frp.store.list(),
    };
  }

  async importBackup(payload) {
    if (!payload || typeof payload !== 'object') throw new AppError('备份文件格式不正确', { status: 400 });
    if (payload.settings) await this.settings.update(payload.settings);
    // 先恢复凭据，动态域名与证书都靠 credentialId 引用它。
    if (Array.isArray(payload.credentials)) await this.credentials.store.replace(payload.credentials);
    if (Array.isArray(payload.ddns)) await this.ddns.store.replace(payload.ddns);
    if (Array.isArray(payload.webRules)) {
      await this.proxy.stop();
      try {
        await this.proxy.store.replace(payload.webRules);
      } finally {
        if (this.settings.get().webEnabled) await this.proxy.start();
      }
    }
    if (Array.isArray(payload.frp)) {
      await this.frp.stopAll();
      await this.frp.store.replace(payload.frp);
      if (this.settings.get().frpEnabled) void this.frp.autoStartAll();
    }
    this.ddns.scheduleNext();
    this.certificates.schedule();
    return this.getStatus();
  }
  async shutdown() {
    this.ddns.stop();
    this.certificates.stop();
    await this.frp.stopAll();
    await this.proxy.stop();
  }
}

module.exports = { LumenService };
