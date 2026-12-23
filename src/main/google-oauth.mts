import { createServer } from 'node:http'
import { once } from 'node:events'
import * as oauth from 'oauth4webapi'

const google = {
  issuer: 'https://accounts.google.com',
  authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
  revocation_endpoint: 'https://oauth2.googleapis.com/revoke'
}

// Main only. Browser launch and credential ownership do not cross the preload bridge.
export function googleDesktop(clientId: string, clientSecret?: string) {
  const client = { client_id: clientId }
  const authenticate = clientSecret ? oauth.ClientSecretPost(clientSecret) : oauth.None()
  const options = () => ({ signal: AbortSignal.timeout(15000) })

  async function authorize(openSystemBrowser: (url: string) => Promise<void>) {
    const state = oauth.generateRandomState()
    const verifier = oauth.generateRandomCodeVerifier()
    const challenge = await oauth.calculatePKCECodeChallenge(verifier)
    const receiver = createServer()
    receiver.listen(0, '127.0.0.1')
    await once(receiver, 'listening')
    const address = receiver.address()
    if (!address || typeof address === 'string') throw Error('UNAVAILABLE')
    const host = '127.0.0.1:' + address.port
    const redirect = 'http://' + host + '/oauth2/callback'
    const { promise, resolve, reject } = Promise.withResolvers<URLSearchParams>()
    let consumed = false
    receiver.on('request', (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.setHeader('Connection', 'close')
      res.setHeader('Referrer-Policy', 'no-referrer')
      if (
        consumed ||
        req.method !== 'GET' ||
        req.headers.host !== host ||
        !req.url?.startsWith('/oauth2/callback?')
      ) {
        res.writeHead(400).end('无效回调')
        return
      }
      const params = new URL(req.url, redirect).searchParams
      if (params.getAll('state').length !== 1 || params.get('state') !== state) {
        res.writeHead(400).end('授权状态不匹配')
        return
      }
      consumed = true
      try {
        if (params.getAll('code').length !== 1) throw Error('AUTH')
        const result = oauth.validateAuthResponse(google, client, params, state)
        res.end('授权回调已收到，请返回往来。')
        resolve(result)
      } catch {
        res.writeHead(400).end('授权未完成，请返回往来。')
        reject(Error('AUTH'))
      }
    })
    const url = new URL(google.authorization_endpoint)
    url.search = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirect,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      access_type: 'offline',
      scope: 'https://mail.google.com/'
    }).toString()
    const timer = setTimeout(() => reject(Error('CANCELLED')), 120000)
    try {
      const [params] = await Promise.all([promise, openSystemBrowser(url.href)])
      const response = await oauth.authorizationCodeGrantRequest(
        google,
        client,
        authenticate,
        params,
        redirect,
        verifier,
        options()
      )
      return await oauth.processAuthorizationCodeResponse(google, client, response)
    } catch {
      throw Error('AUTH')
    } finally {
      clearTimeout(timer)
      receiver.close()
      receiver.closeAllConnections()
    }
  }

  return {
    authorize,
    async refresh(token: string) {
      try {
        const response = await oauth.refreshTokenGrantRequest(
          google,
          client,
          authenticate,
          token,
          options()
        )
        return await oauth.processRefreshTokenResponse(google, client, response)
      } catch {
        throw Error('AUTH')
      }
    },
    async revoke(token: string) {
      try {
        const response = await oauth.revocationRequest(google, client, authenticate, token, options())
        await oauth.processRevocationResponse(response)
      } catch {
        throw Error('AUTH')
      }
    }
  }
}
