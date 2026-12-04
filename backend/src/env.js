const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function resolveEnv(overrides = {}) {
  const packaged = Boolean(process.env.TRIM_APPDEST);
  const appDir = path.resolve(overrides.appDir || process.env.TRIM_APPDEST || REPO_ROOT);
  const dataDir = path.resolve(overrides.dataDir || process.env.TRIM_PKGVAR || path.join(REPO_ROOT, 'dev-data'));
  const webDir = path.resolve(
    overrides.webDir ||
      process.env.WEB_DIR ||
      (packaged ? path.join(appDir, 'web') : path.join(REPO_ROOT, 'frontend', 'dist')),
  );
  const devFrpName = `${process.platform === 'darwin' ? 'darwin' : 'linux'}_${process.arch === 'arm64' ? 'arm64' : 'amd64'}`;
  const frpcBin = path.resolve(
    overrides.frpcBin ||
      process.env.FRPC_BIN ||
      (packaged ? path.join(appDir, 'frp', 'frpc') : path.join(REPO_ROOT, 'vendor', 'frp', devFrpName, 'frpc')),
  );

  const socketPath = overrides.socketPath || process.env.SOCKET_PATH || '';

  return {
    packaged,
    dev: process.env.APP_ENV === 'dev' || overrides.dev === true,
    appDir,
    dataDir,
    webDir,
    frpcBin,
    gatewayPrefix: (overrides.gatewayPrefix || process.env.GATEWAY_PREFIX || '/app/lumen').replace(/\/+$/, ''),
    socketPath: socketPath ? path.resolve(socketPath) : '',
    host: overrides.host || process.env.HOST || '127.0.0.1',
    port: Number(overrides.port || process.env.PORT || 5002),
    allowNoAuth: overrides.allowNoAuth ?? process.env.ALLOW_NO_AUTH === '1',
    version: process.env.TRIM_APPVER || require('../package.json').version,
  };
}

module.exports = { resolveEnv, REPO_ROOT };
