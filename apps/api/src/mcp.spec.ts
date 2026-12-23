import { describe, expect, it, vi } from 'vitest';
import { handleMcp } from './mcp';
import type { AgentScope } from '@devs-who-move/shared-models';
import { HttpError } from './validation';

function request(method: string, params: Record<string, unknown> = {}, clientIp?: string) {
  const version = '2026-07-28';
  return new Request('https://app.example/mcp', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer scoped-token',
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': version,
      'Mcp-Method': method,
      ...(clientIp === undefined ? {} : { 'CF-Connecting-IP': clientIp }),
      ...(typeof params['name'] === 'string' ? { 'Mcp-Name': params['name'] } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': version,
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
}
const auth = (scopes: AgentScope[]) => async () => ({ agent: true, scopes });

describe('MCP weekly recap', () => {
  it('exposes the tool only with the existing activities:read scope and documents caller-side summaries', async () => {
    const dispatch = vi.fn();
    const response = await handleMcp(
      request('tools/list'),
      'https://app.example',
      auth(['activities:read']),
      dispatch,
    );
    const body = await response.json();
    const recap = body.result.tools.find(
      (tool: { name: string }) => tool.name === 'get_weekly_recap',
    );
    expect(recap.inputSchema).toEqual({
      type: 'object',
      properties: {},
      additionalProperties: false,
    });
    expect(recap.description).toMatch(/calling connected agent, not a server-hosted LLM/);
    expect(recap.description).toMatch(/exact dates and coverage limitations/);
    expect(recap.description).toMatch(/do not offer medical advice/);
    const noRead = await handleMcp(
      request('tools/list'),
      'https://app.example',
      auth(['events:read', 'activities:write']),
      dispatch,
    );
    expect(
      (await noRead.json()).result.tools.map((tool: { name: string }) => tool.name),
    ).not.toContain('get_weekly_recap');
  });

  it('dispatches empty arguments to the weekly API with the caller token, not GitHub or an LLM', async () => {
    const payload = {
      period: { start: '2026-11-02', end: '2026-11-08' },
      current: { sessions: 2 },
      summary: '2 sessions',
      coverage: 'Recorded data only',
    };
    const dispatch = vi.fn().mockResolvedValue(Response.json(payload));
    const response = await handleMcp(
      request('tools/call', { name: 'get_weekly_recap', arguments: {} }, '203.0.113.7'),
      'https://app.example',
      auth(['activities:read']),
      dispatch,
    );
    const body = await response.json();
    expect(body.result.structuredContent).toEqual(payload);
    expect(body.result.isError).toBe(false);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const forwarded: Request = dispatch.mock.calls[0][0];
    expect(forwarded.url).toBe('https://app.example/api/insights/weekly');
    expect(forwarded.method).toBe('GET');
    expect(forwarded.headers.get('Authorization')).toBe('Bearer scoped-token');
    expect(forwarded.headers.get('CF-Connecting-IP')).toBe('203.0.113.7');
    expect(forwarded.body).toBeNull();
  });

  it('keeps requests without a client IP header unchanged', async () => {
    const dispatch = vi.fn().mockResolvedValue(Response.json({ activities: [] }));
    await handleMcp(
      request('tools/call', { name: 'list_activities' }),
      'https://app.example',
      auth(['activities:read']),
      dispatch,
    );
    const forwarded: Request = dispatch.mock.calls[0][0];
    expect(forwarded.headers.get('CF-Connecting-IP')).toBeNull();
  });

  it('rejects scope escalation and unexpected arguments before API dispatch', async () => {
    const dispatch = vi.fn();
    for (const [scopes, args] of [
      [['activities:write'], {}],
      [['activities:read'], { username: 'another-user' }],
    ] as [AgentScope[], Record<string, unknown>][]) {
      const response = await handleMcp(
        request('tools/call', { name: 'get_weekly_recap', arguments: args }),
        'https://app.example',
        auth(scopes),
        dispatch,
      );
      expect((await response.json()).result.isError).toBe(true);
    }
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('surfaces API failures instead of success-shaped recaps', async () => {
    const dispatch = vi.fn().mockRejectedValue(new HttpError(502, 'Unavailable indexed data'));
    const response = await handleMcp(
      request('tools/call', { name: 'get_weekly_recap' }),
      'https://app.example',
      auth(['activities:read']),
      dispatch,
    );
    expect((await response.json()).result).toMatchObject({
      isError: true,
      structuredContent: { error: 'Unavailable indexed data' },
    });
  });

  it('rethrows rate-limit errors so the MCP boundary can preserve Retry-After', async () => {
    const dispatch = vi
      .fn()
      .mockRejectedValue(new HttpError(429, 'Too many requests.', { 'Retry-After': '17' }));
    await expect(
      handleMcp(
        request('tools/call', { name: 'get_weekly_recap' }),
        'https://app.example',
        auth(['activities:read']),
        dispatch,
      ),
    ).rejects.toMatchObject({
      status: 429,
      headers: { 'Retry-After': '17' },
    });
  });
});

function legacyRequest(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  authorization = 'Bearer scoped-token',
) {
  return new Request('https://app.example/mcp', {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', ...body }),
  });
}

describe('MCP clients that use the initialize handshake', () => {
  it('answers initialize with a version the client asked for, without 2026-07-28 headers', async () => {
    const response = await handleMcp(
      legacyRequest({
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'claude-code', version: '2' },
        },
      }),
      'https://app.example',
      auth(['activities:read']),
      vi.fn(),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      jsonrpc: '2.0',
      id: 0,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'devs-who-move', version: '0.0.0' },
        instructions: expect.stringContaining('scoped agent tokens'),
      },
    });
  });

  it('offers its newest handshake version when the client asks for one it does not know', async () => {
    const response = await handleMcp(
      legacyRequest({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
      'https://app.example',
      auth(['activities:read']),
      vi.fn(),
    );
    expect((await response.json()).result.protocolVersion).toBe('2025-11-25');
  });

  it('acknowledges notifications with 202 and no body', async () => {
    const response = await handleMcp(
      legacyRequest(
        { method: 'notifications/initialized' },
        { 'MCP-Protocol-Version': '2025-06-18' },
      ),
      'https://app.example',
      auth(['activities:read']),
      vi.fn(),
    );
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
  });

  it('lists and calls tools in the older result shape, still scoped to the token', async () => {
    const dispatch = vi.fn().mockResolvedValue(Response.json({ activities: [] }));
    const list = await handleMcp(
      legacyRequest({ id: 2, method: 'tools/list' }, { 'MCP-Protocol-Version': '2025-06-18' }),
      'https://app.example',
      auth(['activities:read']),
      dispatch,
    );
    const listed = await list.json();
    expect(listed.result.resultType).toBeUndefined();
    expect(listed.result.tools.map((t: { name: string }) => t.name)).toEqual([
      'get_weekly_recap',
      'list_activities',
    ]);

    const call = await handleMcp(
      legacyRequest(
        { id: 3, method: 'tools/call', params: { name: 'list_activities', arguments: {} } },
        { 'MCP-Protocol-Version': '2025-06-18' },
      ),
      'https://app.example',
      auth(['activities:read']),
      dispatch,
    );
    expect(await call.json()).toEqual({
      jsonrpc: '2.0',
      id: 3,
      result: {
        content: [{ type: 'text', text: JSON.stringify({ activities: [] }, null, 2) }],
        structuredContent: { activities: [] },
        isError: false,
      },
    });

    const denied = await handleMcp(
      legacyRequest({
        id: 4,
        method: 'tools/call',
        params: { name: 'create_activity', arguments: {} },
      }),
      'https://app.example',
      auth(['activities:read']),
      dispatch,
    );
    expect((await denied.json()).result.isError).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('answers ping', async () => {
    const response = await handleMcp(
      legacyRequest({ id: 5, method: 'ping' }),
      'https://app.example',
      auth(['events:read']),
      vi.fn(),
    );
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 5, result: {} });
  });

  it('still requires a valid token', async () => {
    const response = await handleMcp(
      legacyRequest({ id: 6, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
      'https://app.example',
      async () => null,
      vi.fn(),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toContain('Bearer');
  });

  it('rejects a protocol version header it does not support', async () => {
    const response = await handleMcp(
      legacyRequest({ id: 7, method: 'tools/list' }, { 'MCP-Protocol-Version': '1900-01-01' }),
      'https://app.example',
      auth(['activities:read']),
      vi.fn(),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe(-32600);
  });

  it('keeps the 2026-07-28 header checks for requests that carry its metadata', async () => {
    const mismatched = request('tools/list');
    const headers = new Headers(mismatched.headers);
    headers.set('Mcp-Method', 'tools/call');
    const response = await handleMcp(
      new Request(mismatched, { headers }),
      'https://app.example',
      auth(['activities:read']),
      vi.fn(),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe(-32020);
  });
});
