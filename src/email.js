import tls from 'node:tls';
import { id, nowIso } from './core.js';

function readReply(socket, expected) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\r\n').filter(Boolean);
      const last = lines[lines.length - 1] || '';
      if (/^\d{3} /.test(last)) {
        socket.off('data', onData);
        const code = Number(last.slice(0, 3));
        if (expected && !expected.includes(code)) reject(new Error(`SMTP ${code}: ${buffer}`));
        else resolve(buffer);
      }
    };
    socket.on('data', onData);
    socket.once('error', reject);
  });
}

function send(socket, command) {
  socket.write(`${command}\r\n`);
}

export async function sendSmtpEmail(config, message, password) {
  if (config.mode === 'dry-run' || !config.host) {
    return { dryRun: true, messageId: id('mail'), acceptedAt: nowIso() };
  }
  if (!password) throw new Error(`缺少 SMTP 密码环境变量 ${config.passEnv}`);

  const port = Number(config.port || 465);
  const socket = tls.connect({ host: config.host, port, servername: config.host });
  await new Promise((resolve, reject) => {
    socket.once('secureConnect', resolve);
    socket.once('error', reject);
  });

  try {
    await readReply(socket, [220]);
    send(socket, 'EHLO opencary.local');
    await readReply(socket, [250]);
    send(socket, 'AUTH LOGIN');
    await readReply(socket, [334]);
    send(socket, Buffer.from(config.user).toString('base64'));
    await readReply(socket, [334]);
    send(socket, Buffer.from(password).toString('base64'));
    await readReply(socket, [235]);
    send(socket, `MAIL FROM:<${config.from || config.user}>`);
    await readReply(socket, [250]);
    send(socket, `RCPT TO:<${message.to}>`);
    await readReply(socket, [250, 251]);
    send(socket, 'DATA');
    await readReply(socket, [354]);

    const body = [
      `From: OpenCary <${config.from || config.user}>`,
      `To: ${message.to}`,
      `Subject: ${message.subject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      message.text || '',
      '',
      '.',
    ].join('\r\n');
    send(socket, body);
    await readReply(socket, [250]);
    send(socket, 'QUIT');
    return { dryRun: false, acceptedAt: nowIso(), to: message.to };
  } finally {
    socket.end();
  }
}
