import net from 'node:net'

/**
 * A tiny SMTP server for a test: it listens on 127.0.0.1, accepts AUTH PLAIN and AUTH LOGIN with any name and password, refuses the
 * addresses it is told to refuse (a 550 at RCPT TO), keeps every message it is given, and decodes the text and the html of each.
 * No STARTTLS: the company relay is saved with security "None". It never sends anything anywhere.
 */
export type Mail = { from: string; to: string[]; subject: string; text: string; html: string; raw: string }

export type Sink = { port: number; mails: Mail[]; refuse: Set<string>; auths: number; close: () => Promise<void> }

const CRLF = '\r\n'

function qp(s: string): string {
  const t = s.replace(/=\r?\n/g, '')
  const bytes: number[] = []
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '=' && /^[0-9A-F]{2}$/i.test(t.slice(i + 1, i + 3))) {
      bytes.push(parseInt(t.slice(i + 1, i + 3), 16))
      i += 2
    } else bytes.push(t.charCodeAt(i))
  }
  return Buffer.from(bytes).toString('utf8')
}

const headerOf = (head: string, name: string) => {
  const m = new RegExp(`^${name}:[ \\t]*((?:.*)(?:\\r?\\n[ \\t].*)*)`, 'im').exec(head)
  return m ? m[1].replace(/\r?\n[ \t]+/g, ' ').trim() : ''
}

function decodeBody(head: string, body: string): string {
  const enc = headerOf(head, 'Content-Transfer-Encoding').toLowerCase()
  if (enc === 'quoted-printable') return qp(body)
  if (enc === 'base64') return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8')
  return body
}

function parts(raw: string): { type: string; body: string }[] {
  const at = raw.indexOf(CRLF + CRLF)
  const head = raw.slice(0, at)
  const body = raw.slice(at + 4)
  const type = headerOf(head, 'Content-Type')
  const boundary = /boundary="?([^";\s]+)"?/i.exec(type)?.[1]
  if (!boundary) return [{ type: type.split(';')[0].toLowerCase(), body: decodeBody(head, body) }]
  return body
    .split(`--${boundary}`)
    .slice(1)
    .filter((p) => !p.startsWith('--'))
    .flatMap((p) => parts(p.replace(/^\r?\n/, '')))
}

function parse(raw: string, from: string, to: string[]): Mail {
  const all = parts(raw)
  const at = raw.indexOf(CRLF + CRLF)
  const subjectRaw = headerOf(raw.slice(0, at), 'Subject')
  const subject = subjectRaw.replace(/=\?UTF-8\?([QB])\?([^?]*)\?=/gi, (_m, k: string, v: string) => (k.toUpperCase() === 'B' ? Buffer.from(v, 'base64').toString('utf8') : qp(v.replace(/_/g, ' '))))
  return {
    from,
    to,
    subject,
    text: all.find((p) => p.type === 'text/plain')?.body || '',
    html: all.find((p) => p.type === 'text/html')?.body || '',
    raw,
  }
}

export function startSink(): Promise<Sink> {
  const mails: Mail[] = []
  const refuse = new Set<string>()
  const sink = { port: 0, mails, refuse, auths: 0 } as Sink
  const sockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => undefined)
    let buf = ''
    let mode: 'cmd' | 'data' | 'user' | 'pass' | 'plain' = 'cmd'
    let from = ''
    let to: string[] = []
    const say = (s: string) => socket.write(s + CRLF)
    say('220 sink ESMTP ready')
    socket.on('data', (chunk) => {
      buf += chunk.toString('latin1')
      for (;;) {
        if (mode === 'data') {
          const end = buf.indexOf(CRLF + '.' + CRLF)
          if (end < 0) return
          const raw = buf.slice(0, end).replace(/\r\n\.\./g, '\r\n.')
          buf = buf.slice(end + 5)
          mails.push(parse(raw, from, to))
          mode = 'cmd'
          say('250 2.0.0 queued')
          continue
        }
        const nl = buf.indexOf(CRLF)
        if (nl < 0) return
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 2)
        if (mode === 'user') { mode = 'pass'; say('334 UGFzc3dvcmQ6'); continue }
        if (mode === 'pass' || mode === 'plain') { mode = 'cmd'; sink.auths += 1; say('235 2.7.0 accepted'); continue }
        const cmd = line.toUpperCase()
        if (cmd.startsWith('EHLO')) say('250-sink' + CRLF + '250-AUTH PLAIN LOGIN' + CRLF + '250 8BITMIME')
        else if (cmd.startsWith('HELO')) say('250 sink')
        else if (cmd.startsWith('AUTH PLAIN')) {
          if (line.trim().split(/\s+/).length > 2) { sink.auths += 1; say('235 2.7.0 accepted') } else { mode = 'plain'; say('334 ') }
        } else if (cmd.startsWith('AUTH LOGIN')) {
          if (line.trim().split(/\s+/).length > 2) { mode = 'pass'; say('334 UGFzc3dvcmQ6') } else { mode = 'user'; say('334 VXNlcm5hbWU6') }
        } else if (cmd.startsWith('MAIL FROM')) { from = /<([^>]*)>/.exec(line)?.[1] || ''; to = []; say('250 2.1.0 ok') }
        else if (cmd.startsWith('RCPT TO')) {
          const rcpt = (/<([^>]*)>/.exec(line)?.[1] || '').toLowerCase()
          if (refuse.has(rcpt)) say('550 5.1.1 no such mailbox')
          else { to.push(rcpt); say('250 2.1.5 ok') }
        } else if (cmd === 'DATA') { mode = 'data'; say('354 end with a line holding a dot') }
        else if (cmd === 'RSET' || cmd === 'NOOP') say('250 2.0.0 ok')
        else if (cmd === 'QUIT') { say('221 2.0.0 bye'); socket.end() }
        else say('502 5.5.2 not understood')
      }
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      sink.port = (server.address() as net.AddressInfo).port
      sink.close = () => new Promise<void>((done) => { for (const s of sockets) s.destroy(); server.close(() => done()) })
      resolve(sink)
    })
  })
}
