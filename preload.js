// 参考 https://github.com/lion1ou/calendar 的 preload 实现，用 Node 发起请求规避跨域限制
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');

function decodeBody(buffer, encoding) {
  const enc = String(encoding || '').toLowerCase();
  if (enc.includes('gzip')) return zlib.gunzipSync(buffer);
  if (enc.includes('deflate')) return zlib.inflateSync(buffer);
  if (enc.includes('br')) return zlib.brotliDecompressSync(buffer);
  return buffer;
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    client
      .get(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0',
          'Accept': 'application/json, text/plain, */*',
          'Accept-Encoding': 'gzip, deflate'
        }
      }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          try {
            const buffer = decodeBody(Buffer.concat(chunks), res.headers['content-encoding']);
            const text = buffer.toString('utf8');
            resolve({ data: JSON.parse(text), status: res.statusCode });
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

window.utoolsApi = { get: httpGet };
