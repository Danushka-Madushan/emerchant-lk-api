export async function apiRequest(baseUrl, path, options = {}) {
  const headers = { ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}) };
  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  if (options.body !== undefined && !isFormData) headers["Content-Type"] = "application/json";
  const response = await fetch(new URL(path, baseUrl), {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : isFormData ? options.body : JSON.stringify(options.body),
    signal: AbortSignal.timeout(options.timeoutMs || 20000),
  });
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw }; }
  const expected = options.expectedStatus;
  const accepted = expected === undefined ? response.ok : (Array.isArray(expected) ? expected : [expected]).includes(response.status);
  if (!accepted) throw new Error(`${options.method || "GET"} ${path}: HTTP ${response.status} ${JSON.stringify(data)}`);
  return data;
}
