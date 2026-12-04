const http = require('node:http');

const PREFIX = '/.well-known/acme-challenge/';

class HttpChallengeServer {
  constructor({ logger }) {
    this.logger = logger;
    this.tokens = new Map();
    this.server = null;
    this.port = 0;
  }

  setToken(host, token, keyAuthorization) {
    this.tokens.set(`${host.toLowerCase()}:${token}`, keyAuthorization);
  }

  removeToken(host, token) {
    this.tokens.delete(`${host.toLowerCase()}:${token}`);
  }

  async start(port, host = '0.0.0.0') {
    if (this.server) {
      if (this.port === port) return;
      await this.stop();
    }
    this.server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://placeholder');
      if (!url.pathname.startsWith(PREFIX)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const token = url.pathname.slice(PREFIX.length);
      const hostname = String(req.headers.host || '').split(':')[0];
      const value = this.tokens.get(`${hostname}:${token}`) || this.tokens.get(`:${token}`);
      if (!value) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(value) });
      res.end(value);
    });

    await new Promise((resolve, reject) => {
      const onError = (error) => {
        this.server = null;
        reject(new Error(`ACME HTTP 验证端口 ${port} 无法监听：${error.message}`));
      };
      this.server.once('error', onError);
      this.server.listen(port, host, () => {
        this.server.off('error', onError);
        this.port = this.server.address().port;
        this.logger.info('cert', `ACME HTTP 验证服务已监听 ${host}:${this.port}`);
        resolve();
      });
    });
  }

  async stop() {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    this.port = 0;
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
      setTimeout(resolve, 1000).unref?.();
    });
  }
}

module.exports = { HttpChallengeServer, PREFIX };
