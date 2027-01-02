#!/usr/bin/env node
/**
 * Throwaway stand-ins for the two push services, for e2e/notifications-login.spec.ts. Prints `export` lines for a shell:
 *
 *   eval "$(node e2e/push-provider-env.mjs)"      # then start the backend and run the spec from this same shell
 *
 * What it makes, fresh on every run (nothing is kept in the repo and none of it is a real key):
 *   VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY   a P-256 key pair, so the backend says "web push is set up" and signs its requests
 *   FCM_SERVICE_ACCOUNT / FCM_API_BASE     a service-account key (made here, RSA) whose token address and FCM address are a local
 *                                          port; the spec listens on it and plays Google (it never reaches the internet)
 *   E2E_WEBPUSH_PORT / _CERT / _KEY        a local HTTPS port and a self-signed certificate for it: the spec plays the browsers' push
 *                                          service there, and NODE_EXTRA_CA_CERTS lets the backend trust it
 * Web push needs `openssl` on the PATH (for the certificate). Without these variables the spec skips its push tests and says why.
 *
 * Some machines re-sign local TLS traffic (an antivirus "web shield", a company proxy): a client is then handed the shield's certificate,
 * not the one made here, and refuses it. The script checks that on its own port; when it is the case it does not set NODE_EXTRA_CA_CERTS
 * and sets NODE_TLS_REJECT_UNAUTHORIZED=0 instead (and says so on stderr), so the backend still reaches the stand-in. That is for the
 * throwaway test backend started from this shell only.
 */
import { createECDH, generateKeyPairSync } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer as createHttpsServer, get as httpsGet } from 'node:https'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })

/**
 * Whether a client that trusts the certificate made here is really handed it. Null when it is; otherwise who signed what the client
 * received instead (a shield that re-signs local TLS traffic).
 */
async function resignedBy(certFile, keyFile) {
  const server = createHttpsServer({ cert: readFileSync(certFile), key: readFileSync(keyFile) }, (_req, res) => res.end('ok'))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const ask = (options) =>
    new Promise((resolve) => {
      const req = httpsGet({ host: '127.0.0.1', port, path: '/', ...options }, (res) => {
        resolve({ ok: true, issuer: res.socket.getPeerCertificate().issuer })
        res.resume()
      })
      req.on('error', () => resolve({ ok: false }))
    })
  try {
    if ((await ask({ ca: readFileSync(certFile) })).ok) return null
    const seen = await ask({ rejectUnauthorized: false })
    return seen.issuer?.O || seen.issuer?.CN || 'an unknown signer'
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

const q = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`
const out = {}

// Web push keys (VAPID): the public key is the 65-byte uncompressed point, the private key the 32-byte scalar, both base64url.
const ecdh = createECDH('prime256v1')
ecdh.generateKeys()
out.VAPID_PUBLIC_KEY = ecdh.getPublicKey().toString('base64url')
out.VAPID_PRIVATE_KEY = ecdh.getPrivateKey().toString('base64url')

// The push service the browsers would use, as a local HTTPS port with a certificate the backend is told to trust.
const dir = mkdtempSync(join(tmpdir(), 'mangoflo-e2e-push-'))
const cert = join(dir, 'cert.pem')
const key = join(dir, 'key.pem')
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { stdio: 'ignore' })
out.E2E_WEBPUSH_PORT = await freePort()
out.E2E_WEBPUSH_CERT = cert
out.E2E_WEBPUSH_KEY = key
const resigned = await resignedBy(cert, key)
if (resigned) {
  out.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  console.error(`push-provider-env: this machine re-signs local TLS traffic (${resigned}), so the backend is told not to check the certificate of the push stand-in (NODE_TLS_REJECT_UNAUTHORIZED=0). Use it for the test backend only.`)
} else {
  out.NODE_EXTRA_CA_CERTS = cert
}

// Firebase: a service-account key whose token address and messages address are one local port.
const fcmPort = await freePort()
out.FCM_API_BASE = `http://127.0.0.1:${fcmPort}`
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
const account = { type: 'service_account', project_id: 'mangoflo-e2e', client_email: 'push@mangoflo-e2e.iam.gserviceaccount.com', private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: `${out.FCM_API_BASE}/token` }
out.FCM_SERVICE_ACCOUNT = Buffer.from(JSON.stringify(account)).toString('base64')

for (const [k, v] of Object.entries(out)) console.log(`export ${k}=${q(v)}`)
