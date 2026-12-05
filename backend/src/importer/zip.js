const zlib = require('node:zlib');

// 通过中央目录解析 ZIP：Lucky 的包用 data descriptor 写入，
// 本地文件头里的压缩长度可能为 0，只有中央目录才可靠。
function readZipEntries(buffer) {
  const entries = new Map();

  // 从尾部找 End Of Central Directory
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i > buffer.length - 66000; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) return entries;

  const total = buffer.readUInt16LE(eocd + 10);
  let pointer = buffer.readUInt32LE(eocd + 16);

  for (let index = 0; index < total; index += 1) {
    if (pointer + 46 > buffer.length || buffer.readUInt32LE(pointer) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(pointer + 10);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const localOffset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.slice(pointer + 46, pointer + 46 + nameLength).toString('utf8');
    pointer += 46 + nameLength + extraLength + commentLength;

    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.slice(dataStart, dataStart + compressedSize);

    try {
      entries.set(name, method === 0 ? raw : zlib.inflateRawSync(raw));
    } catch {
      // 单个条目解不出来就跳过，不影响其余文件。
    }
  }
  return entries;
}

function pickCertificate(entries) {
  let certificatePem = '';
  let keyPem = '';
  for (const [name, data] of entries) {
    const text = data.toString('utf8');
    if (!name.includes('issuerCertificate') && !certificatePem && text.includes('BEGIN CERTIFICATE')) {
      certificatePem = text.endsWith('\n') ? text : `${text}\n`;
    }
    if (!keyPem && /BEGIN (EC |RSA )?PRIVATE KEY/.test(text)) {
      keyPem = text.endsWith('\n') ? text : `${text}\n`;
    }
  }
  return { certificatePem, keyPem };
}

function extractCertificate(zipBase64) {
  if (!zipBase64) return null;
  const entries = readZipEntries(Buffer.from(zipBase64, 'base64'));
  const { certificatePem, keyPem } = pickCertificate(entries);
  if (!certificatePem || !keyPem) return null;
  return { certificatePem, keyPem };
}

module.exports = { readZipEntries, extractCertificate };
