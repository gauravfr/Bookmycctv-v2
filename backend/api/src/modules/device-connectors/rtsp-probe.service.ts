import { createHash, randomBytes } from 'node:crypto';
import { createConnection, type Socket } from 'node:net';

export interface RtspProbeResult {
  reachable: boolean;
  authenticated: boolean;
  descriptionAvailable: boolean;
  udpSetupAccepted: boolean;
  streamAvailable: boolean;
  statusCode?: number;
  codecs: string[];
}

type RtspResponse = { statusCode: number; headers: Map<string, string>; body: string };
const md5 = (value: string) => createHash('md5').update(value).digest('hex');

const parseChallenge = (value: string) => {
  const scheme = /^\s*(Basic|Digest)\s+/i.exec(value)?.[1]?.toLowerCase();
  const parameters = new Map<string, string>();
  for (const match of value.matchAll(/([a-z][a-z0-9_-]*)=(?:"([^"]*)"|([^,\s]+))/gi))
    parameters.set(match[1]!.toLowerCase(), match[2] ?? match[3] ?? '');
  return { scheme, parameters };
};

const digestAuthorization = (
  challenge: Map<string, string>, username: string, password: string, method: string, uri: string,
) => {
  const realm = challenge.get('realm') ?? '';
  const nonce = challenge.get('nonce') ?? '';
  const algorithm = (challenge.get('algorithm') ?? 'MD5').toUpperCase();
  if (!realm || !nonce || !['MD5', 'MD5-SESS'].includes(algorithm)) return undefined;
  const cnonce = randomBytes(12).toString('hex');
  const qop = challenge.get('qop')?.split(',').map((v) => v.trim().toLowerCase()).find((v) => v === 'auth');
  let ha1 = md5(`${username}:${realm}:${password}`);
  if (algorithm === 'MD5-SESS') ha1 = md5(`${ha1}:${nonce}:${cnonce}`);
  const ha2 = md5(`${method}:${uri}`);
  const nc = '00000001';
  const response = qop ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${nonce}:${ha2}`);
  const values = [
    `username="${username.replaceAll('"', '\\"')}"`, `realm="${realm.replaceAll('"', '\\"')}"`,
    `nonce="${nonce}"`, `uri="${uri}"`, `response="${response}"`, `algorithm=${algorithm}`,
  ];
  const opaque = challenge.get('opaque');
  if (opaque) values.push(`opaque="${opaque}"`);
  if (qop) values.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  return `Digest ${values.join(', ')}`;
};

export class RtspProbeService {
  private readResponse(socket: Socket, timeoutMs: number) {
    return new Promise<RtspResponse>((resolve, reject) => {
      let response = Buffer.alloc(0);
      const timer = setTimeout(() => socket.destroy(new Error('RTSP timeout')), timeoutMs);
      const fail = (error: Error) => { clearTimeout(timer); reject(error); };
      socket.once('error', fail);
      socket.on('data', (chunk: Buffer) => {
        response = Buffer.concat([response, chunk]);
        const headerEnd = response.indexOf('\r\n\r\n');
        if (headerEnd < 0) return;
        const headerText = response.subarray(0, headerEnd).toString('utf8');
        const contentLength = Number(/content-length:\s*(\d+)/i.exec(headerText)?.[1] ?? 0);
        if (response.length < headerEnd + 4 + contentLength) return;
        clearTimeout(timer);
        socket.off('error', fail);
        const lines = headerText.split('\r\n');
        const headers = new Map<string, string>();
        for (const line of lines.slice(1)) {
          const separator = line.indexOf(':');
          if (separator > 0) headers.set(line.slice(0, separator).trim().toLowerCase(), line.slice(separator + 1).trim());
        }
        resolve({
          statusCode: Number(/^RTSP\/\d\.\d\s+(\d{3})/.exec(lines[0] ?? '')?.[1] ?? 0), headers,
          body: response.subarray(headerEnd + 4, headerEnd + 4 + contentLength).toString('utf8'),
        });
      });
    });
  }

  public async probe(input: { host: string; port: number; path: string; username: string; password: string; timeoutMs: number }): Promise<RtspProbeResult> {
    const uri = `rtsp://${input.host}:${input.port}${input.path.startsWith('/') ? input.path : `/${input.path}`}`;
    const socket = createConnection({ host: input.host, port: input.port });
    let cseq = 0;
    const request = async (authorization?: string) => {
      if (socket.readyState === 'opening') await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
      cseq += 1;
      socket.write(`DESCRIBE ${uri} RTSP/1.0\r\nCSeq: ${cseq}\r\nAccept: application/sdp\r\n${authorization ? `Authorization: ${authorization}\r\n` : ''}\r\n`);
      return this.readResponse(socket, input.timeoutMs);
    };
    try {
      let response = await request();
      if (response.statusCode === 401 && input.username) {
        const challenge = parseChallenge(response.headers.get('www-authenticate') ?? '');
        const authorization = challenge.scheme === 'basic'
          ? `Basic ${Buffer.from(`${input.username}:${input.password}`).toString('base64')}`
          : challenge.scheme === 'digest'
            ? digestAuthorization(challenge.parameters, input.username, input.password, 'DESCRIBE', uri)
            : undefined;
        if (authorization) response = await request(authorization);
      }
      const codecs = [...response.body.matchAll(/a=rtpmap:\d+\s+([^/\r\n]+)/gi)].map((m) => m[1]!).filter((v, i, all) => all.indexOf(v) === i);
      const descriptionAvailable = response.statusCode === 200 && /m=video/i.test(response.body);
      return {
        reachable: response.statusCode > 0, authenticated: response.statusCode !== 401, descriptionAvailable,
        udpSetupAccepted: false, streamAvailable: false, statusCode: response.statusCode || undefined, codecs,
      };
    } finally { socket.destroy(); }
  }
}
