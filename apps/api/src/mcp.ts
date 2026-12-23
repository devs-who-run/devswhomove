import type { AgentScope } from '@devs-who-move/shared-models';
import { HttpError } from './validation';

const PROTOCOL_VERSION = '2026-07-28';
// Streamable HTTP versions that start with an `initialize` handshake. Clients that send no
// 2026-07-28 request metadata (for example Claude Code) are served with these, newest first.
const LEGACY_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const INSTRUCTIONS =
  'Use scoped agent tokens. Available tools read your own activities and factual weekly aggregate recaps, record public activities individually or in bulk, and read upcoming public events. Recap data is supplied to the caller, not a hosted LLM; include dates and limitations and do not offer medical advice. Profile privacy still applies.';
const SERVER_INFO = { name: 'devs-who-move', version: '0.0.0' };
const SERVER_META = { 'io.modelcontextprotocol/serverInfo': SERVER_INFO };
const ALL_SCOPES: AgentScope[] = ['activities:read', 'activities:write', 'events:read'];
const SPORT_ENUM = ['Running', 'Cycling', 'Tennis', 'Walking', 'Swimming', 'Strength', 'Other'];
const ACTIVITY_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 100 },
    sport: { type: 'string', enum: SPORT_ENUM },
    occurredAt: { type: 'string', format: 'date-time' },
    duration: {
      type: 'number',
      minimum: 1,
      maximum: 1440,
      description: 'Duration in minutes.',
    },
    distance: { type: 'number', minimum: 0, maximum: 2000, description: 'Distance in km.' },
    steps: {
      type: 'integer',
      minimum: 0,
      maximum: 1000000,
      description: 'Optional step count. Only kept for Walking activities.',
    },
    notes: { type: 'string', maxLength: 2000 },
    idempotencyKey: {
      type: 'string',
      minLength: 1,
      maxLength: 128,
      description: 'Stable key to prevent duplicate activity imports. GitHub accounts only.',
    },
  },
  required: ['title', 'sport', 'occurredAt', 'duration'],
  additionalProperties: false,
};

interface McpIdentity {
  agent: boolean;
  scopes: AgentScope[];
}

type RequestId = string | number;
type ApiDispatcher = (request: Request) => Promise<Response>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function response(body: unknown, status = 200, headers?: HeadersInit): Response {
  const resultHeaders = new Headers(headers);
  resultHeaders.set('Cache-Control', 'no-store');
  return Response.json(body, { status, headers: resultHeaders });
}

function rpcError(
  id: RequestId | undefined,
  code: number,
  message: string,
  status = 400,
  data?: unknown,
): Response {
  return response(
    {
      jsonrpc: '2.0',
      ...(id === undefined ? {} : { id }),
      error: { code, message, ...(data === undefined ? {} : { data }) },
    },
    status,
  );
}

function unauthorized(): Response {
  return response({ error: 'Use a valid scoped agent bearer token.' }, 401, {
    'WWW-Authenticate':
      'Bearer realm="devs-who-move MCP", scope="activities:read activities:write events:read"',
  });
}

function complete(id: RequestId, result: Record<string, unknown>, status = 200): Response {
  return response(
    {
      jsonrpc: '2.0',
      id,
      result: { resultType: 'complete', ...result, _meta: SERVER_META },
    },
    status,
  );
}

function legacyComplete(id: RequestId, result: Record<string, unknown>): Response {
  return response({ jsonrpc: '2.0', id, result });
}

type Reply = (result: Record<string, unknown>) => Response;

function tool(name: string, description: string, requiredScope: AgentScope, inputSchema: object) {
  return { name, description, requiredScope, inputSchema };
}

const TOOLS = [
  tool(
    'get_weekly_recap',
    'Read factual fitness totals for your last completed UTC Monday–Sunday and the previous week, including private aggregate totals. Data is supplied to the calling connected agent, not a server-hosted LLM. Summarize factual totals with exact dates and coverage limitations; do not offer medical advice. No raw activity titles, notes, health details, or private locations are returned.',
    'activities:read',
    { type: 'object', properties: {}, additionalProperties: false },
  ),
  tool(
    'list_activities',
    'List your latest activities. Returns only your own activities, including private activities.',
    'activities:read',
    { type: 'object', properties: {}, additionalProperties: false },
  ),
  tool(
    'create_activity',
    'Record a public activity on your account. Profile privacy still applies.',
    'activities:write',
    ACTIVITY_INPUT_SCHEMA,
  ),
  tool(
    'create_activities',
    'Record 1-100 public activities. Returns a result for each item; valid items are saved even when others fail. Profile privacy still applies.',
    'activities:write',
    {
      type: 'object',
      properties: {
        activities: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: ACTIVITY_INPUT_SCHEMA,
        },
      },
      required: ['activities'],
      additionalProperties: false,
    },
  ),
  tool(
    'list_upcoming_events',
    'List upcoming public community events. Attendee identities are not included.',
    'events:read',
    { type: 'object', properties: {}, additionalProperties: false },
  ),
];

function visibleTools(scopes: AgentScope[]) {
  return TOOLS.filter((entry) => scopes.includes(entry.requiredScope)).map(
    ({ requiredScope: _requiredScope, ...definition }) => definition,
  );
}

async function readBody(request: Request): Promise<unknown> {
  const declaredLength = Number(request.headers.get('Content-Length') || 0);
  if (declaredLength > 1_048_576) throw new Error('Request body is too large.');
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Request body is required.');

  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 1_048_576) {
      await reader.cancel();
      throw new Error('Request body is too large.');
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function apiRequest(
  original: Request,
  path: string,
  method: 'GET' | 'POST',
  data?: Record<string, unknown>,
  idempotencyKey?: string,
): Request {
  const headers = new Headers({
    Authorization: original.headers.get('Authorization') || '',
  });
  const clientIp = original.headers.get('CF-Connecting-IP');
  if (clientIp !== null) headers.set('CF-Connecting-IP', clientIp);
  if (data) headers.set('Content-Type', 'application/json');
  if (idempotencyKey !== undefined) headers.set('Idempotency-Key', idempotencyKey);
  return new Request(new URL(path, original.url), {
    method,
    headers,
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
}

async function callApi(dispatchApi: ApiDispatcher, request: Request) {
  try {
    const result = await dispatchApi(request);
    const payload: unknown = await result.json();
    const data = isRecord(payload) ? payload : {};
    return {
      ok: result.ok,
      data,
      message: typeof data['error'] === 'string' ? data['error'] : 'The API request failed.',
    };
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    if (error.status === 429) throw error;
    return { ok: false, data: { error: error.message }, message: error.message };
  }
}

function toolResult(reply: Reply, data: Record<string, unknown>, isError = false): Response {
  return reply({
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
    isError,
  });
}

export async function handleMcp(
  request: Request,
  appUrl: string,
  authenticate: () => Promise<McpIdentity | null>,
  dispatchApi: ApiDispatcher,
): Promise<Response> {
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(appUrl).origin)
    return rpcError(undefined, -32600, 'Invalid Origin.', 403);

  if (request.method !== 'POST')
    return new Response(null, { status: 405, headers: { Allow: 'POST' } });

  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json'))
    return rpcError(undefined, -32600, 'Content-Type must be application/json.');

  const acceptedTypes = (request.headers.get('Accept') || '')
    .split(',')
    .map((type) => type.trim().split(';', 1)[0].toLowerCase());
  if (!acceptedTypes.includes('application/json') || !acceptedTypes.includes('text/event-stream'))
    return rpcError(
      undefined,
      -32600,
      'Accept must include application/json and text/event-stream.',
      406,
    );

  let message: unknown;
  try {
    message = await readBody(request);
  } catch (error) {
    const isJsonError = error instanceof SyntaxError;
    return rpcError(
      undefined,
      isJsonError ? -32700 : -32600,
      isJsonError ? 'Parse error.' : error instanceof Error ? error.message : 'Invalid request.',
    );
  }

  if (!isRecord(message) || message['jsonrpc'] !== '2.0' || typeof message['method'] !== 'string')
    return rpcError(undefined, -32600, 'Invalid JSON-RPC request.');

  const method = message['method'];
  const params = isRecord(message['params']) ? message['params'] : {};
  const meta = isRecord(params['_meta']) ? params['_meta'] : {};
  const requestedVersion = meta['io.modelcontextprotocol/protocolVersion'];
  const protocolHeader = request.headers.get('MCP-Protocol-Version');
  const legacy = requestedVersion === undefined;

  // Older clients send notifications such as notifications/initialized without an ID.
  if (legacy && message['id'] === undefined && method.startsWith('notifications/'))
    return new Response(null, { status: 202, headers: { 'Cache-Control': 'no-store' } });

  const id = message['id'];
  if (
    (typeof id !== 'string' && typeof id !== 'number') ||
    (typeof id === 'number' && (!Number.isSafeInteger(id) || !Number.isFinite(id)))
  )
    return rpcError(undefined, -32600, 'A request ID is required.');

  const requestId = id as RequestId;
  const reply: Reply = (result) =>
    legacy ? legacyComplete(requestId, result) : complete(requestId, result);

  if (legacy) {
    if (protocolHeader !== null && !LEGACY_PROTOCOL_VERSIONS.includes(protocolHeader))
      return rpcError(requestId, -32600, 'Unsupported MCP-Protocol-Version header.', 400, {
        supported: [PROTOCOL_VERSION, ...LEGACY_PROTOCOL_VERSIONS],
        requested: protocolHeader,
      });
  } else if (
    typeof protocolHeader !== 'string' ||
    typeof requestedVersion !== 'string' ||
    protocolHeader !== requestedVersion ||
    request.headers.get('Mcp-Method') !== method
  )
    return rpcError(requestId, -32020, 'MCP request headers do not match the request body.');

  if (
    !legacy &&
    (!isRecord(meta['io.modelcontextprotocol/clientCapabilities']) ||
      (meta['io.modelcontextprotocol/clientInfo'] !== undefined &&
        !isRecord(meta['io.modelcontextprotocol/clientInfo'])))
  )
    return rpcError(requestId, -32600, 'Request _meta is invalid.');

  if (!legacy && requestedVersion !== PROTOCOL_VERSION)
    return rpcError(requestId, -32022, 'Unsupported protocol version.', 400, {
      supported: [PROTOCOL_VERSION],
      requested: requestedVersion,
    });

  if (!legacy && method === 'tools/call') {
    if (typeof params['name'] !== 'string' || request.headers.get('Mcp-Name') !== params['name'])
      return rpcError(requestId, -32020, 'Mcp-Name does not match the request body.');
  }

  const auth = await authenticate();
  if (!auth?.agent) return unauthorized();

  if (legacy && method === 'initialize') {
    const asked = params['protocolVersion'];
    return reply({
      protocolVersion:
        typeof asked === 'string' && LEGACY_PROTOCOL_VERSIONS.includes(asked)
          ? asked
          : LEGACY_PROTOCOL_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions: INSTRUCTIONS,
    });
  }

  if (legacy && method === 'ping') return reply({});

  if (!legacy && method === 'server/discover') {
    return complete(requestId, {
      supportedVersions: [PROTOCOL_VERSION],
      capabilities: { tools: {} },
      instructions: INSTRUCTIONS,
      ttlMs: 3_600_000,
      cacheScope: 'private',
    });
  }

  if (method === 'tools/list') {
    if (legacy) return reply({ tools: visibleTools(auth.scopes) });
    return complete(requestId, {
      tools: visibleTools(auth.scopes),
      ttlMs: 60_000,
      cacheScope: 'private',
    });
  }

  if (method !== 'tools/call') return rpcError(requestId, -32601, 'Method not found.', 404);

  if (typeof params['name'] !== 'string')
    return rpcError(requestId, -32602, 'Tool name is required.');
  const name = params['name'];
  const definition = TOOLS.find((entry) => entry.name === name);
  if (!definition) return rpcError(requestId, -32602, `Unknown tool: ${name}.`);

  if (!auth.scopes.includes(definition.requiredScope))
    return toolResult(
      reply,
      { error: `This token needs ${definition.requiredScope} permission.` },
      true,
    );

  const args = params['arguments'] === undefined ? {} : params['arguments'];
  if (!isRecord(args)) return rpcError(requestId, -32602, 'Tool arguments must be an object.');
  const allowedArguments =
    name === 'create_activity'
      ? Object.keys(ACTIVITY_INPUT_SCHEMA.properties)
      : name === 'create_activities'
        ? ['activities']
        : [];
  const unexpectedArgument = Object.keys(args).find((key) => !allowedArguments.includes(key));
  if (unexpectedArgument)
    return toolResult(reply, { error: `Unexpected tool argument: ${unexpectedArgument}.` }, true);

  if (name === 'list_activities') {
    const result = await callApi(dispatchApi, apiRequest(request, '/api/activities', 'GET'));
    return toolResult(reply, result.ok ? result.data : { error: result.message }, !result.ok);
  }

  if (name === 'get_weekly_recap') {
    const result = await callApi(dispatchApi, apiRequest(request, '/api/insights/weekly', 'GET'));
    return toolResult(reply, result.ok ? result.data : { error: result.message }, !result.ok);
  }

  if (name === 'list_upcoming_events') {
    const result = await callApi(dispatchApi, apiRequest(request, '/api/events', 'GET'));
    return toolResult(reply, result.ok ? result.data : { error: result.message }, !result.ok);
  }

  if (name === 'create_activities') {
    const result = await callApi(
      dispatchApi,
      apiRequest(request, '/api/activities/bulk', 'POST', args),
    );
    return toolResult(reply, result.ok ? result.data : { error: result.message }, !result.ok);
  }

  const { idempotencyKey, ...activity } = args;
  if (idempotencyKey !== undefined && typeof idempotencyKey !== 'string')
    return toolResult(reply, { error: 'Idempotency key must be a string.' }, true);
  const result = await callApi(
    dispatchApi,
    apiRequest(request, '/api/activities', 'POST', activity, idempotencyKey),
  );
  return toolResult(
    reply,
    result.ok
      ? { ...result.data, visibility: 'public', source: 'agent' }
      : { error: result.message },
    !result.ok,
  );
}
