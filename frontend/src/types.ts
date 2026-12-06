export type DdnsProviderId = 'cloudflare' | 'aliyun' | 'dnspod' | 'dynv6' | 'callback';

export interface CredentialField {
  key: string;
  label: string;
  type: 'text' | 'password' | 'textarea';
  required: boolean;
  hint?: string;
}

export interface DdnsProvider {
  id: DdnsProviderId;
  label: string;
  credentialFields: CredentialField[];
  supportsProxied: boolean;
}

export type DdnsRecordType = 'A' | 'AAAA' | 'A+AAAA';

export interface DdnsHistoryItem {
  at: number;
  ok: boolean;
  message: string;
}

export interface Credential {
  id: string;
  name: string;
  provider: string;
  providerLabel: string;
  values: Record<string, string>;
  hasSecrets: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface DdnsRecord {
  id: string;
  domain: string;
  zone: string;
  recordType: DdnsRecordType;
  ttl: number;
  proxied: boolean;
  enabled: boolean;
  remark: string;
  lastRunAt: number;
  lastResult: '' | 'ok' | 'error';
  lastMessage: string;
  lastIp: string;
  lastIpV6: string;
  changedAt: number;
}

export interface IpSource {
  mode: 'sources' | 'interface' | 'router' | 'command';
  command: string;
  interface: string;
  router: { host: string; port: number; username: string; password: string; command: string };
}

export interface DdnsProfile {
  id: string;
  name: string;
  provider: string;
  providerLabel: string;
  credentialId: string;
  ipv4: IpSource;
  ipv6: IpSource;
  enabled: boolean;
  minTtl: number;
  lastRunAt: number;
  lastResult: '' | 'ok' | 'error';
  lastMessage: string;
  lastIp: string;
  lastIpV6: string;
  lastAppliedIp: string;
  lastAppliedAt: number;
  pendingIp: string;
  pendingCount: number;
  createdAt: number;
  records: DdnsRecord[];
}

export type CertificateSource = 'acme' | 'upload' | 'path';
export type CertificateStatus = 'missing' | 'valid' | 'expiring' | 'expired' | 'error' | 'pending';

export interface Certificate {
  id: string;
  name: string;
  domains: string[];
  source: CertificateSource;
  challenge: 'dns-01' | 'http-01';
  provider: string;
  credentialId: string;
  credentials: Record<string, string>;
  zone: string;
  httpPort: number;
  keyType: 'ec-256' | 'rsa-2048';
  importPath: string;
  keyPath: string;
  enabled: boolean;
  status: CertificateStatus;
  effectiveStatus: CertificateStatus;
  notBefore: number;
  notAfter: number;
  issuer: string;
  serial: string;
  lastIssuedAt: number;
  lastCheckedAt: number;
  lastError: string;
  autoRenew: boolean;
  hasCertificate: boolean;
  hasKey: boolean;
  daysLeft: number | null;
}

export type RuleType = 'proxy' | 'redirect' | 'static';

export interface WebSubrule {
  id: string;
  name: string;
  enabled: boolean;
  domains: string[];
  pathPrefix: string;
  target: string;
  ruleType: RuleType;
  rewrite: boolean;
  preserveHost: boolean;
  ignoreTlsVerify: boolean;
  addXForwarded: boolean;
  addXRealIp: boolean;
  basicAuth: string;
  cors: boolean;
  websocket: boolean;
  statusCode: number;
  connectTimeoutMs: number;
  requests?: number;
  lastRequestAt?: number;
  status?: string;
}

export interface WebRule {
  id: string;
  name: string;
  enabled: boolean;
  listenHost: string;
  port: number;
  tls: boolean;
  certificateId: string;
  defaultSubrule: WebSubrule | null;
  subrules: WebSubrule[];
  active: boolean;
  listenError: string;
  requests: number;
  createdAt: number;
}

export type FrpProxyType = 'tcp' | 'udp' | 'http' | 'https' | 'tcpmux' | 'stcp' | 'xtcp' | 'sudp';

export interface FrpProxy {
  id: string;
  name: string;
  type: FrpProxyType;
  enabled: boolean;
  localIP: string;
  localPort: number;
  remotePort: number;
  customDomains: string[];
  subdomain: string;
  locations: string[];
  httpUser: string;
  httpPassword: string;
  hostHeaderRewrite: string;
  secretKey: string;
  allowUsers: string[];
  useEncryption: boolean;
  useCompression: boolean;
  bandwidthLimit: string;
  bandwidthLimitMode: 'client' | 'server';
  loadBalancerGroup: string;
  loadBalancerGroupKey: string;
  healthCheck: FrpHealthCheck;
  requestHeaders: FrpNamedValue[];
  responseHeaders: FrpNamedValue[];
  metadatas: FrpNamedValue[];
  status?: { name: string; status: string; err: string; local_addr: string; remote_addr: string } | null;
}

export interface FrpVisitor {
  id: string;
  name: string;
  type: 'stcp' | 'xtcp' | 'sudp';
  enabled: boolean;
  serverName: string;
  serverUser: string;
  secretKey: string;
  bindAddr: string;
  bindPort: number;
  useEncryption: boolean;
  useCompression: boolean;
  protocol: 'quic' | 'kcp';
  keepTunnelOpen: boolean;
}

export interface FrpTransport {
  poolCount: number;
  tcpMux: boolean;
  tcpMuxKeepaliveInterval: number;
  connectServerLocalIP: string;
  dialServerTimeout: number;
  dialServerKeepalive: number;
  heartbeatInterval: number;
  heartbeatTimeout: number;
  quic: { keepalivePeriod: number; maxIdleTimeout: number; maxIncomingStreams: number };
  tls: {
    enable: boolean;
    certFile: string;
    keyFile: string;
    trustedCaFile: string;
    serverName: string;
    useSystemCa: boolean;
    disableCustomTLSFirstByte: boolean;
  };
}

export interface FrpNamedValue {
  name: string;
  value: string;
}

export interface FrpHealthCheck {
  type: '' | 'tcp' | 'http';
  timeoutSeconds: number;
  maxFailed: number;
  intervalSeconds: number;
  path: string;
  httpHeaders: FrpNamedValue[];
}

export interface FrpInstance {
  id: string;
  name: string;
  enabled: boolean;
  autoStart: boolean;
  serverAddr: string;
  serverPort: number;
  user: string;
  token: string;
  protocol: 'tcp' | 'kcp' | 'quic' | 'websocket' | 'wss';
  tls: boolean;
  tlsServerName: string;
  tlsTrustedCaFile: string;
  proxyUrl: string;
  poolCount: number;
  logLevel: string;
  clientId: string;
  loginFailExit: boolean;
  natHoleStunServer: string;
  transport: FrpTransport;
  log: { maxDays: number; disablePrintColor: boolean };
  adminPort: number;
  adminUser: string;
  adminPassword: string;
  proxies: FrpProxy[];
  visitors: FrpVisitor[];
  status: 'stopped' | 'starting' | 'running' | 'error';
  running: boolean;
  pid: number | null;
  lastError: string;
  startedAt: number;
}

export interface Settings {
  ddnsEnabled: boolean;
  ddnsIntervalSeconds: number;
  ddnsConfirmRounds: number;
  ipSourcesV4: string[];
  ipSourcesV6: string[];
  ipInterface: string;
  publicIpOverride: string;
  webEnabled: boolean;
  sslEnabled: boolean;
  sslRenewDays: number;
  sslCheckHours: number;
  acmeEmail: string;
  acmeDirectory: string;
  acmeCustomDirectory: string;
  acmePreferredChain: string;
  acmeUseStaging: boolean;
  frpEnabled: boolean;
  logLevel: string;
}

export interface Status {
  app: { version: string; packaged: boolean };
  runtime: { platform: string; arch: string; node: string; hostname: string; uptimeSec: number };
  settings: Settings;
  summary: {
    ddnsTotal: number;
    ddnsError: number;
    certificates: number;
    certificatesExpiring: number;
    webRules: number;
    webActive: number;
    frpInstances: number;
    frpRunning: number;
  };
  proxyStats: { requests: number; activeConnections: number; listeners: number };
  lastErrors: Array<{ id: number; time: number; level: string; source: string; message: string }>;
}

export interface LogEntry {
  id: number;
  time: number;
  level: string;
  source: string;
  message: string;
}

export interface Me {
  id: string;
  username: string;
  isAdmin: boolean;
  local: boolean;
}
