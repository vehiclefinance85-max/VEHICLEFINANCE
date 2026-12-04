export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}

let branchId: string | null = null;
export const setApiBranch = (id: string | null): void => {
  branchId = id;
};

function baseHeaders(hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (hasBody) headers["Content-Type"] = "application/json";
  if (branchId) headers["X-Branch-Id"] = branchId;
  return headers;
}

async function toError(res: Response): Promise<ApiError> {
  const data = (await res.json().catch(() => ({}))) as { error?: string; fields?: Record<string, string>; details?: { field?: string } };
  const message = data.error ?? "Request failed";
  // A conflict can point at one field (e.g. a duplicate Aadhaar), so the form can show it beside that input.
  const fields = data.fields ?? (data.details?.field ? { [data.details.field]: message } : undefined);
  return new ApiError(res.status, message, fields);
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
    headers: baseHeaders(init.body !== undefined),
    credentials: "include",
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  if (!res.ok) throw await toError(res);
  return (await res.json()) as T;
}

/** Downloads a file response (e.g. CSV export) through the browser's save flow. */
export async function download(path: string, filename: string): Promise<void> {
  const res = await fetch(`/api${path}`, { headers: baseHeaders(false), credentials: "include" });
  if (!res.ok) throw await toError(res);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Sends one file as the raw request body (details go in the query string). The server judges the type from the file's own bytes. */
export async function uploadFile<T = unknown>(path: string, file: File): Promise<T> {
  const headers = baseHeaders(false);
  headers["Content-Type"] = file.type;
  const res = await fetch(`/api${path}`, { method: "POST", headers, credentials: "include", body: file });
  if (!res.ok) throw await toError(res);
  return (await res.json()) as T;
}
