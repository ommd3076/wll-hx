// HTTP client for the local server. Same origin only; every answer is JSON.

export class ApiError extends Error {
    constructor(status, body) {
        super((body && body.error) || `request failed with status ${status}`);
        this.status = status;
        this.body = body || {};
    }
}

async function readBody(res) {
    const text = await res.text();
    if (!text) return {};
    try {
        return JSON.parse(text);
    } catch (_err) {
        return { error: 'the server sent an unreadable answer' };
    }
}

async function request(method, path, { json, keepalive = false } = {}) {
    const init = {
        method,
        cache: 'no-store',
        credentials: 'omit',
        keepalive,
        headers: {},
    };
    if (json !== undefined) {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(json);
    }
    const res = await fetch(path, init);
    const body = await readBody(res);
    if (!res.ok) throw new ApiError(res.status, body);
    return body;
}

export const fetchState = () => request('GET', '/api/state');

export const putSettings = (revision, settings, { keepalive = false } = {}) =>
    request('PUT', '/api/settings', { json: { revision, settings }, keepalive });

export const putPreset = (name, revision, settings) =>
    request('PUT', `/api/presets/${encodeURIComponent(name)}`, { json: { revision, settings } });

export const applyPreset = (name, revision) =>
    request('POST', `/api/presets/${encodeURIComponent(name)}/apply`, { json: { revision } });

// The server wants a JSON content type on every write, so DELETE sends an empty object.
export const deletePreset = (name, revision) =>
    request('DELETE', `/api/presets/${encodeURIComponent(name)}?revision=${encodeURIComponent(String(revision))}`, { json: {} });
