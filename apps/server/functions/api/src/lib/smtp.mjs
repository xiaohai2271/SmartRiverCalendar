/**
 * 轻量 SMTP 客户端（零依赖，支持 SSL 直连 465 与 STARTTLS）
 * 仅在配置 SMTP_HOST 时启用
 */
import net from 'node:net'
import tls from 'node:tls'

export async function sendSmtpMail({ host, port = 465, secure = true, user, pass, from, to, subject, text }) {
  if (!host) return false
  const timeoutMs = 12000

  function connectOnce(isSecure) {
    return new Promise((resolve, reject) => {
      const socket = isSecure
        ? tls.connect({ host, port, servername: host, rejectUnauthorized: false })
        : net.connect({ host, port })
      const cleanup = () => socket.removeAllListeners('data')
      socket.setTimeout(timeoutMs, () => {
        socket.destroy()
        reject(new Error('SMTP 连接超时'))
      })
      socket.once(isSecure ? 'secureConnect' : 'connect', () => {
        cleanup()
        resolve(socket)
      })
      socket.once('error', (err) => {
        cleanup()
        reject(err)
      })
    })
  }

  async function readReply(socket) {
    return new Promise((resolve, reject) => {
      let buf = ''
      const onData = (chunk) => {
        buf += chunk.toString('utf8')
        // 多行回复以 "250 " 结束（第 4 字符为空格）
        const lines = buf.split(/\r?\n/)
        const last = lines.filter(Boolean).pop() || ''
        if (last.length >= 4 && last[3] === ' ') {
          socket.off('data', onData)
          socket.off('error', onErr)
          resolve(buf)
        }
      }
      const onErr = (e) => {
        socket.off('data', onData)
        reject(e)
      }
      socket.on('data', onData)
      socket.once('error', onErr)
    })
  }

  async function cmd(socket, command, expectCodes) {
    const replyPromise = readReply(socket)
    socket.write(command + '\r\n')
    const reply = await replyPromise
    const code = parseInt(reply.slice(0, 3), 10)
    if (expectCodes && !expectCodes.includes(code)) {
      throw new Error(`SMTP 错误 (${code}): ${reply.trim()}`)
    }
    return { code, reply }
  }

  try {
    let socket = await connectOnce(secure)
    await readReply(socket)
    await cmd(socket, `EHLO smartriver.local`, [250])
    if (!secure && port !== 465) {
      const ehlo = await cmd(socket, 'EHLO smartriver.local', [250])
      if (ehlo.reply.includes('STARTTLS')) {
        await cmd(socket, 'STARTTLS', [220])
        socket = await new Promise((resolve, reject) => {
          const tlsSock = tls.connect({ socket, servername: host, rejectUnauthorized: false }, () => resolve(tlsSock))
          tlsSock.once('error', reject)
        })
        await cmd(socket, 'EHLO smartriver.local', [250])
      }
    }
    if (user && pass) {
      const auth = Buffer.from(`\u0000${user}\u0000${pass}`).toString('base64')
      await cmd(socket, `AUTH PLAIN ${auth}`, [235])
    }
    await cmd(socket, `MAIL FROM:<${from || user}>`, [250])
    await cmd(socket, `RCPT TO:<${to}>`, [250, 251])
    await cmd(socket, 'DATA', [354])
    const safeSubject = Buffer.from(subject, 'utf8').toString('base64')
    const safeBody = Buffer.from(text, 'utf8').toString('base64')
    const rawMsg = [
      `From: ${from || user}`,
      `To: ${to}`,
      `Subject: =?UTF-8?B?${safeSubject}?=`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      safeBody,
      '.',
    ].join('\r\n')
    await cmd(socket, rawMsg, [250])
    await cmd(socket, 'QUIT', [221]).catch(() => undefined)
    socket.end()
    return true
  } catch (e) {
    throw e
  }
}
