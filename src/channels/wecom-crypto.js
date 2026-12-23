import crypto from 'node:crypto';

const BLOCK_SIZE = 32;

function pkcs7Pad(buffer) {
  const padLength = BLOCK_SIZE - (buffer.length % BLOCK_SIZE);
  return Buffer.concat([buffer, Buffer.alloc(padLength, padLength)]);
}

function pkcs7Unpad(buffer) {
  const padLength = buffer[buffer.length - 1];
  if (padLength < 1 || padLength > BLOCK_SIZE) throw new Error('invalid_pkcs7_padding');
  for (let i = buffer.length - padLength; i < buffer.length; i += 1) {
    if (buffer[i] !== padLength) throw new Error('invalid_pkcs7_padding');
  }
  return buffer.subarray(0, buffer.length - padLength);
}

export function wecomSignature(token, timestamp, nonce, encrypted) {
  return crypto
    .createHash('sha1')
    .update([token, timestamp, nonce, encrypted].sort().join(''))
    .digest('hex');
}

function aesKey(encodingAesKey) {
  if (!/^[A-Za-z0-9+/]{43}$/.test(encodingAesKey || '')) {
    throw new Error('EncodingAESKey 必须为 43 位 Base64 字符');
  }
  const key = Buffer.from(`${encodingAesKey}=`, 'base64');
  if (key.length !== 32) throw new Error('EncodingAESKey 解码后必须为 32 字节');
  return key;
}

export function decryptWecomMessage(encodingAesKey, expectedReceiveId, encryptedBase64) {
  const key = aesKey(encodingAesKey);
  const iv = key.subarray(0, 16);
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  decipher.setAutoPadding(false);

  const ciphertext = Buffer.from(encryptedBase64, 'base64');
  const decrypted = pkcs7Unpad(Buffer.concat([decipher.update(ciphertext), decipher.final()]));

  const messageLength = decrypted.subarray(16, 20).readUInt32BE(0);
  const message = decrypted.subarray(20, 20 + messageLength).toString('utf8');
  const receiveId = decrypted.subarray(20 + messageLength).toString('utf8');

  if (expectedReceiveId && receiveId !== expectedReceiveId) {
    throw new Error('企业微信消息接收方 ID 不匹配');
  }
  return message;
}

export function encryptWecomMessage(encodingAesKey, receiveId, message) {
  const key = aesKey(encodingAesKey);
  const iv = key.subarray(0, 16);
  const randomPrefix = crypto.randomBytes(16);
  const body = Buffer.from(message, 'utf8');
  const id = Buffer.from(receiveId, 'utf8');
  const lengthBuffer = Buffer.alloc(4);
  lengthBuffer.writeUInt32BE(body.length, 0);

  const plaintext = pkcs7Pad(Buffer.concat([randomPrefix, lengthBuffer, body, id]));
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]).toString('base64');
}

export function verifyWecomSignature({ token, timestamp, nonce, signature, encrypted }) {
  const expected = wecomSignature(token, timestamp, nonce, encrypted);
  if (typeof signature !== 'string' || signature.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

export function parseWecomXml(xml) {
  const text = String(xml || '');
  const result = {};
  for (const tag of [
    'ToUserName', 'FromUserName', 'CreateTime', 'MsgType', 'Content',
    'MsgId', 'AgentID', 'Event', 'EventKey', 'Encrypt',
  ]) {
    const cdata = text.match(new RegExp(`<${tag}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${tag}>`));
    if (cdata) {
      result[tag] = cdata[1];
      continue;
    }
    const plain = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
    if (plain) result[tag] = plain[1].trim();
  }
  return result;
}

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildWecomPassiveReply({ token, encodingAesKey, receiveId, nonce, timestamp = Math.floor(Date.now() / 1000) }, content) {
  const encrypted = encryptWecomMessage(encodingAesKey, receiveId, content);
  const signature = wecomSignature(token, String(timestamp), nonce, encrypted);
  return `<xml>
<Encrypt><![CDATA[${encrypted}]]></Encrypt>
<MsgSignature><![CDATA[${signature}]]></MsgSignature>
<TimeStamp>${timestamp}</TimeStamp>
<Nonce><![CDATA[${xmlEscape(nonce)}]]></Nonce>
</xml>`;
}
