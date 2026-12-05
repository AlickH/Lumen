const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SettingsStore } = require('./settings');
const { DdnsManager } = require('./ddns/manager');
const { CertificateManager } = require('./certificates/manager');
const { WebProxyManager } = require('./proxy/manager');
const { FrpManager } = require('./frp/manager');
const { listProviders } = require('./ddns/providers');
const { detectPublicIp } = require('./ddns/ip-source');
const { AppError } = require('./errors');
const { fetchFromLucky, buildPlan, summarize } = require('./importer/lucky');
const { extractCertificate } = require('./importer/zip');

class LumenService {
  constructor({ env, logger }) {
    this.env = env;
    this.logger = logger;
    this.dataDir = env.dataDir;
    this.settings = new SettingsStore(this.dataDir);
    this.certificates = new CertificateManager({
      dataDir: this.dataDir,
      logger,
      settings: this.settings,
      onChanged: () => {
        void this.reloadProxyCertificates();
      },
      findUsers: (certificateId) =>
        this.proxy
          .list()
          .filter((rule) => rule.certificateId === certificateId)
          .map((rule) => rule.name),
    });
    this.ddns = new DdnsManager({ dataDir: this.dataDir, logger, settings: this.settings });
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
    await this.certificates.init();
    await this.ddns.init();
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

  async detectIp(family) {
    const settings = this.settings.get();
    const sources = family === 6 ? settings.ipSourcesV6 : settings.ipSourcesV4;
    return detectPublicIp({
      family: family === 6 ? 6 : 4,
      sources,
      interfaceName: settings.ipInterface,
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
      ddns: this.ddns.store.list(),
      certificates: this.certificates.store.list().map(({ certificatePem, keyPem, ...rest }) => rest),
      webRules: this.proxy.store.list(),
      frp: this.frp.store.list(),
    };
  }

  async importBackup(payload) {
    if (!payload || typeof payload !== 'object') throw new AppError('备份文件格式不正确', { status: 400 });
    if (payload.settings) await this.settings.update(payload.settings);
    if (Array.isArray(payload.ddns)) await this.ddns.store.replace(payload.ddns);
    if (Array.isArray(payload.webRules)) {
      await this.proxy.stop();
      await this.proxy.store.replace(payload.webRules);
      if (this.settings.get().webEnabled) await this.proxy.start();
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

  // 从 Lucky 读取 → 生成迁移计划（dryRun 只回报计划，不落库）。
  async importFromLucky({ baseUrl, username, password, dryRun = false }) {
    const dump = await fetchFromLucky({ baseUrl, username, password });
    const plan = buildPlan(dump);
    const summary = summarize(plan);
    if (dryRun) return { dryRun: true, summary, plan };

    return this.applyLuckyPlan(plan);
  }

  async applyLuckyPlan(plan) {
    const applied = { ddns: 0, certificates: 0, web: 0, subrules: 0, frp: 0 };
    const errors = [];

    for (const item of plan.ddns) {
      if (item.action !== 'migrate') continue;
      try { await this.ddns.create(item.payload); applied.ddns += 1; }
      catch (error) { errors.push(`${item.source}：${error.message}`); }
    }
    // 证书先落库，Web 规则才能引用它。有证书包时直接导入 PEM，避免重新签发。
    for (const item of plan.certificates) {
      try {
        const pem = extractCertificate(item.zipBase64);
        if (pem) {
          await this.certificates.create({
            ...item.payload,
            source: 'upload',
            certificatePem: pem.certificatePem,
            keyPem: pem.keyPem,
          });
        } else {
          await this.certificates.create(item.payload);
        }
        applied.certificates += 1;
      } catch (error) { errors.push(`${item.source}：${error.message}`); }
    }
    // TLS 规则必须绑定一张可用证书：按子规则域名去匹配刚导入的证书。
    const usable = this.certificates.list().filter((item) => item.hasCertificate && item.hasKey);
    const pickCertificate = (rule) => {
      if (!rule.tls) return '';
      const hosts = rule.subrules.flatMap((sub) => sub.domains);
      const matched = usable.find((cert) =>
        hosts.some((host) => cert.domains.some((domain) => {
          const bare = domain.replace(/^\*\./, '');
          return host === bare || host.endsWith(`.${bare}`);
        })),
      );
      return (matched || usable[0])?.id || '';
    };

    for (const item of plan.web) {
      try {
        const certificateId = pickCertificate(item.payload);
        if (item.payload.tls && !certificateId) {
          errors.push(`${item.source}：没有可用证书，已跳过 TLS 规则`);
          continue;
        }
        await this.proxy.create({ ...item.payload, certificateId });
        applied.web += 1;
        applied.subrules += item.subruleCount || 0;
      } catch (error) { errors.push(`${item.source}：${error.message}`); }
    }
    for (const item of plan.frp) {
      try { await this.frp.create(item.payload); applied.frp += 1; }
      catch (error) { errors.push(`${item.source}：${error.message}`); }
    }

    if (this.settings.get().webEnabled) await this.proxy.start();
    return { dryRun: false, summary: summarize(plan), applied, errors, status: await this.getStatus() };
  }

  async shutdown() {
    this.ddns.stop();
    this.certificates.stop();
    await this.frp.stopAll();
    await this.proxy.stop();
  }
}

module.exports = { LumenService };
