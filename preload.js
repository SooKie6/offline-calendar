// uTools 天气请求桥接：仅允许和风天气相关域名与固定路径，强制 https
const https = require('node:https');
const zlib = require('node:zlib');
const net = require('node:net');

const TIMEOUT_MS = 8000;
const MAX_BYTES = 1024 * 1024;
const ALLOWED_PATHS = new Set(['/geo/v2/city/lookup', '/v7/weather/now']);
const allowedHosts = new Set([
  'devapi.qweather.com',
  'api.qweather.com',
  'geoapi.qweather.com'
]);

function normalizeHost(host) {
  if (typeof host !== 'string') return '';
  const value = host.trim().toLowerCase();
  if (!value || value.length > 253) return '';
  if (/[/\\?#@:]/.test(value)) return '';
  if (net.isIP(value)) return '';
  if (value === 'localhost' || value.endsWith('.localhost')) return '';
  if (!/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(value)) return '';
  return value;
}

function setWeatherHost(host) {
  const normalized = normalizeHost(host);
  if (!normalized) throw new Error('API Host 格式不合法');
  allowedHosts.add(normalized);
  return normalized;
}

function decodeBody(buffer, encoding) {
  const enc = String(encoding || '').toLowerCase();
  if (enc.includes('gzip')) return zlib.gunzipSync(buffer);
  if (enc.includes('deflate')) return zlib.inflateSync(buffer);
  if (enc.includes('br')) return zlib.brotliDecompressSync(buffer);
  return buffer;
}

function qweatherGet(host, path, params) {
  const normalizedHost = normalizeHost(host);
  return new Promise((resolve, reject) => {
    if (!normalizedHost || !allowedHosts.has(normalizedHost)) {
      reject(new Error('未授权的 API Host'));
      return;
    }
    if (!ALLOWED_PATHS.has(path)) {
      reject(new Error('不允许的请求路径'));
      return;
    }

    let target;
    try {
      target = new URL(`https://${normalizedHost}${path}`);
      Object.entries(params || {}).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
          target.searchParams.set(key, String(value));
        }
      });
    } catch (err) {
      reject(err);
      return;
    }

    const req = https.get(target, {
      headers: {
        'User-Agent': 'uTools-Calendar/1.0',
        'Accept': 'application/json',
        'Accept-Encoding': 'gzip, deflate'
      }
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        reject(new Error('天气接口不支持重定向'));
        return;
      }

      const contentType = String(res.headers['content-type'] || '').toLowerCase();
      if (!contentType.includes('json')) {
        res.resume();
        reject(new Error('天气接口返回了非 JSON 内容'));
        return;
      }

      const chunks = [];
      let total = 0;
      let settled = false;

      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_BYTES) {
          settled = true;
          req.destroy(new Error('天气接口响应过大'));
          return;
        }
        chunks.push(chunk);
      });

      res.on('end', () => {
        if (settled) return;
        try {
          const decoded = decodeBody(Buffer.concat(chunks), res.headers['content-encoding']);
          if (decoded.length > MAX_BYTES) throw new Error('天气接口响应过大');
          resolve({ data: JSON.parse(decoded.toString('utf8')), status: res.statusCode });
        } catch (err) {
          reject(err);
        }
      });
    });

    req.setTimeout(TIMEOUT_MS, () => {
      req.destroy(new Error('天气接口请求超时'));
    });
    req.on('error', reject);
  });
}

window.utoolsApi = { setWeatherHost, qweatherGet };
