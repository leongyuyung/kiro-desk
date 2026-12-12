import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { crc32 } from 'node:zlib'

function awsHeader(name, value) {
  const key = Buffer.from(name)
  const text = Buffer.from(value)
  const header = Buffer.alloc(4 + key.length + text.length)
  header[0] = key.length
  key.copy(header, 1)
  header[key.length + 1] = 7
  header.writeUInt16BE(text.length, key.length + 2)
  text.copy(header, key.length + 4)
  return header
}

function awsFrame(type, body, messageType = 'event') {
  const headers = Buffer.concat([awsHeader(':message-type', messageType), awsHeader(':event-type', type)])
  const payload = Buffer.from(JSON.stringify(body))
  const frame = Buffer.alloc(16 + headers.length + payload.length)
  frame.writeUInt32BE(frame.length, 0)
  frame.writeUInt32BE(headers.length, 4)
  frame.writeUInt32BE(crc32(frame.subarray(0, 8)), 8)
  headers.copy(frame, 12)
  payload.copy(frame, 12 + headers.length)
  frame.writeUInt32BE(crc32(frame.subarray(0, -4)), frame.length - 4)
  return frame
}

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}

export async function startUpstream() {
  const calls = []
  let behavior = () => ({})
  const server = createServer(async (req, res) => {
    const chunks = []
    try {
      for await (const chunk of req) chunks.push(chunk)
      const raw = Buffer.concat(chunks).toString('utf8')
      const body = raw ? JSON.parse(raw) : {}
      const url = new URL(req.url, 'http://127.0.0.1')
      const bearer = (req.headers.authorization ?? '').replace(/^Bearer /i, '')
      const content = body.conversationState?.currentMessage?.userInputMessage?.content ?? body.fixture ?? ''
      const call = {
        path: url.pathname,
        host: req.headers['x-simulation-upstream'],
        bearer,
        tokenType: req.headers.tokentype ?? req.headers['x-amzn-codewhisperer-token-type'],
        hasProfile: Object.hasOwn(body, 'profileArn') || url.searchParams.has('profileArn'),
        content,
        refreshToken: body.refreshToken
      }
      calls.push(call)
      const outcome = behavior(call)
      if (outcome.delay) await delay(outcome.delay)
      if (outcome.status) return json(res, outcome.status, outcome.error ?? { message: 'Synthetic failure' })
      if (url.pathname === '/token' || url.pathname === '/refreshToken') {
        return json(res, 200, { accessToken: `refreshed-${body.refreshToken}`, refreshToken: `rotated-${body.refreshToken}`, expiresIn: 3600 })
      }
      if (/usageLimits/i.test(url.pathname)) {
        return json(res, 200, {
          userInfo: outcome.userInfo,
          usageBreakdownList: [{ resourceType: 'AGENTIC_REQUEST', currentUsage: 5, usageLimit: 100 }]
        })
      }
      if (/generateAssistantResponse/i.test(url.pathname)) {
        res.writeHead(200, { 'content-type': 'application/vnd.amazon.eventstream' })
        const text = awsFrame('assistantResponseEvent', { content: `Reply from ${bearer}` })
        res.write(text.subarray(0, 13))
        if (outcome.partialFailure) {
          res.write(text.subarray(13))
          await delay(20)
          return res.end(awsFrame('SyntheticFailure', { message: 'Upstream failed after output' }, 'exception'))
        }
        res.write(text.subarray(13))
        res.write(awsFrame('meteringEvent', { usage: 0.25, unit: 'credit' }))
        return res.end(awsFrame('metadataEvent', { stopReason: 'end_turn' }))
      }
      if (url.pathname === '/v1/responses') return json(res, 200, { response: bearer, fixture: content })
      if (/models/i.test(url.pathname)) return json(res, 200, { models: [] })
      return json(res, 404, { message: 'Unrecognized synthetic route' })
    } catch (error) {
      if (!res.headersSent) json(res, 500, { message: String(error) })
      else res.destroy(error)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    calls,
    setBehavior(handler = () => ({})) { behavior = handler },
    async close() {
      server.closeAllConnections()
      await new Promise((done) => server.close(done))
    }
  }
}
