// uTools 天气请求桥接：仅允许 Open-Meteo 免费天气接口的固定域名与路径，强制 https
const https = require('https');
const zlib = require('zlib');
const net = require('net');

const TIMEOUT_MS = 8000;
const MAX_BYTES = 1024 * 1024;
const ALLOWED_PATHS = ['/v1/search', '/v1/forecast'];
const ALLOWED_HOSTS = ['geocoding-api.open-meteo.com', 'api.open-meteo.com'];

// Node 的英文报错一律翻译成中文，界面上不出现英文
const NETWORK_TEXT = {
  ENOTFOUND: '无法解析天气服务域名，请检查网络',
  EAI_AGAIN: '域名解析暂时失败，请稍后重试',
  EAI_FAIL: '域名解析失败，请稍后重试',
  EAI_NODATA: '未能解析天气服务域名，请稍后重试',
  ECONNREFUSED: '无法连接天气服务，可能被防火墙拦截',
  ETIMEDOUT: '天气服务连接超时，网络可能受限或需要代理',
  ESOCKETTIMEDOUT: '天气服务连接超时，网络可能受限或需要代理',
  ECONNABORTED: '请求被中断，可能是网络不稳定',
  ECONNRESET: '连接被中断，可能被网关或代理拦截',
  EPIPE: '连接被中断，可能被网关或代理拦截',
  ERR_STREAM_PREMATURE_CLOSE: '连接被中断，可能被网关或代理拦截',
  EHOSTUNREACH: '无法访问天气服务',
  EHOSTDOWN: '无法访问天气服务，对方主机当前不可达',
  ENETUNREACH: '网络不可达，请检查网络连接',
  ENETDOWN: '网络不可用，请检查网络连接',
  EADDRNOTAVAIL: '无法发起天气请求，本机网络不可用',
  EPROTO: '与天气服务的连接协议异常，请稍后重试',
  ERR_TLS_CERT_ALTNAME_INVALID: '天气服务证书与域名不匹配',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'HTTPS 证书校验失败，通常是代理拦截所致',
  UNABLE_TO_GET_ISSUER_CERT: 'HTTPS 证书校验失败，通常是代理拦截所致',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'HTTPS 证书校验失败，通常是代理拦截所致',
  CERT_UNTRUSTED: 'HTTPS 证书校验失败，通常是代理拦截所致',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'HTTPS 证书校验失败，通常是代理拦截所致',
  SELF_SIGNED_CERT_IN_CHAIN: 'HTTPS 证书校验失败，通常是代理拦截所致',
  CERT_HAS_EXPIRED: '天气服务证书已过期',
  ERR_TLS_PROTOCOL_VERSION_CLASH: '与天气服务的加密协议版本不匹配，请更新系统或客户端',
  WRONG_VERSION_NUMBER: '与天气服务建立加密连接失败，可能被代理拦截'
};

function describeError(err) {
  const code = String((err && err.code) || '');
  if (NETWORK_TEXT[code]) return NETWORK_TEXT[code];
  const msg = String((err && err.message) || err || '');
  if (/certificate|self[-_ ]?signed|unable to verify|ssl|tls/i.test(msg)) {
    return 'HTTPS 证书校验失败，通常是代理拦截所致';
  }
  if (/proxy/i.test(msg)) return '网络代理导致请求失败';
  if (/socket hang up|premature close|other side closed/i.test(msg)) {
    return '连接被中断，可能被网关或代理拦截';
  }
  // http 解析器错误一律是 HPE_* 前缀，逐个列举不如按前缀归类
  if (/^HPE_/.test(code)) return '天气服务返回内容异常，请稍后重试';
  if (/[一-龥]/.test(msg)) return msg;
  // 走到这里说明是没预料到的英文错误：原文只进日志，界面上仍然保持全中文
  console.warn('天气请求遇到未识别的错误：', code || '(无 code)', msg || '(无 message)');
  return '天气服务暂时不可用，请稍后重试';
}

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

function decodeBody(buffer, encoding) {
  const enc = String(encoding || '').toLowerCase();
  if (enc.indexOf('gzip') >= 0) return zlib.gunzipSync(buffer);
  if (enc.indexOf('deflate') >= 0) return zlib.inflateSync(buffer);
  if (enc.indexOf('br') >= 0 && typeof zlib.brotliDecompressSync === 'function') {
    return zlib.brotliDecompressSync(buffer);
  }
  return buffer;
}

function buildQuery(params) {
  const pairs = [];
  Object.keys(params || {}).forEach(function (key) {
    const value = params[key];
    if (value === undefined || value === null || value === '') return;
    pairs.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)));
  });
  return pairs.join('&');
}

function weatherGet(host, path, params) {
  const normalizedHost = normalizeHost(host);
  return new Promise(function (resolve, reject) {
    if (!normalizedHost || ALLOWED_HOSTS.indexOf(normalizedHost) < 0) {
      reject(new Error('天气服务域名不在白名单内'));
      return;
    }
    if (ALLOWED_PATHS.indexOf(path) < 0) {
      reject(new Error('天气服务请求路径不允许'));
      return;
    }

    let settled = false;
    let req = null;

    function done(error, result) {
      if (settled) return;
      settled = true;
      if (error) {
        try {
          if (req && typeof req.destroy === 'function') req.destroy();
          else if (req && typeof req.abort === 'function') req.abort();
        } catch (ignored) {}
        reject(error);
      } else {
        resolve(result);
      }
    }

    try {
      const query = buildQuery(params);
      req = https.get({
        protocol: 'https:',
        hostname: normalizedHost,
        port: 443,
        path: query ? path + '?' + query : path,
        method: 'GET',
        timeout: TIMEOUT_MS,
        headers: {
          'User-Agent': 'uTools-Calendar/1.0',
          'Accept': 'application/json',
          'Accept-Encoding': 'gzip, deflate'
        }
      }, function (res) {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400) {
          done(new Error('天气服务返回了重定向，无法跟随'));
          return;
        }

        const contentType = String((res.headers && res.headers['content-type']) || '').toLowerCase();
        if (contentType.indexOf('json') < 0) {
          done(new Error('天气服务返回了非 JSON 内容'));
          return;
        }

        const chunks = [];
        let total = 0;

        res.on('data', function (chunk) {
          total += chunk.length;
          if (total > MAX_BYTES) {
            done(new Error('天气服务响应过大'));
            return;
          }
          chunks.push(chunk);
        });

        res.on('aborted', function () {
          done(new Error('连接被中断，可能被网关或代理拦截'));
        });

        res.on('end', function () {
          if (settled) return;
          settled = true;
          try {
            const buffer = Buffer.concat(chunks);
            if (buffer.length > MAX_BYTES) throw new Error('天气服务响应过大');
            resolve({ data: JSON.parse(decodeBody(buffer, res.headers['content-encoding']).toString('utf8')), status: status });
          } catch (err) {
            reject(new Error(describeError(err)));
          }
        });
      });

      req.on('timeout', function () {
        done(new Error('天气服务连接超时，网络可能受限或需要代理'));
      });

      req.on('error', function (err) {
        done(new Error(describeError(err)));
      });
    } catch (err) {
      done(new Error(describeError(err)));
    }
  });
}

window.utoolsApi = { weatherGet: weatherGet };
