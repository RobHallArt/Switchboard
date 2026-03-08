// ─── Types ──────────────────────────────────────────────────────────────────

// Server-side format (no IDs, menu sub-flows as action.steps)
export interface ServerExtension {
  number: string;
  name: string;
  flow: ServerAction[];
  onHangup?: ServerAction[];
}

export type ServerAction = { type: string; [key: string]: unknown };

// UI-side format (with IDs for React keys + selection)
export interface UINode {
  id: string;
  type: string;
  props: Record<string, unknown>;
}

export interface UIExtension {
  id: string;
  number: string;
  name: string;
  flow: UINode[];
  onHangup: UINode[];
}

export interface StatusData {
  uptime: number;
  registrations: number;
  activeCalls: number;
  flowSessions: number;
  flowExtensions: number;
}

export interface Registration {
  user: string;
  aor: string;
  contactUri: string;
  contactAddress: string;
  contactPort: number;
  ttl: number;
  registeredAt: number;
}

export interface CallsData {
  proxyCalls: {
    callId: string;
    state: string;
    callerUri: string;
    calleeUri: string;
    createdAt: number;
  }[];
  flowSessionCount: number;
  total: number;
}

export interface SwitchboardEvent {
  type: string;
  data: Record<string, unknown>;
  timestamp: number;
}

// ─── ID Generation ──────────────────────────────────────────────────────────

let _idCounter = 1;
export function genId(): string {
  return `n_${_idCounter++}_${Date.now().toString(36)}`;
}

// ─── Format Conversion ──────────────────────────────────────────────────────

export function serverToUI(ext: ServerExtension, index: number): UIExtension {
  return {
    id: `ext_${index}_${ext.number}`,
    number: ext.number,
    name: ext.name,
    flow: ext.flow.map(actionToNode),
    onHangup: (ext.onHangup || []).map(actionToNode),
  };
}

function actionToNode(action: ServerAction): UINode {
  const id = genId();
  const { type, ...rest } = action;

  if (type === "menu" && rest.options) {
    const serverOpts = rest.options as Record<
      string,
      { label: string; action?: { type: string; steps: ServerAction[] } | null }
    >;
    const uiOpts: Record<string, { label: string; flow: UINode[] }> = {};
    for (const [digit, opt] of Object.entries(serverOpts)) {
      uiOpts[digit] = {
        label: opt.label,
        flow: opt.action?.steps ? opt.action.steps.map(actionToNode) : [],
      };
    }
    return { id, type, props: { ...rest, options: uiOpts } };
  }

  if (type === "apiCall" && rest.thenAction) {
    const then = rest.thenAction as { type: string; steps: ServerAction[] };
    return {
      id,
      type,
      props: {
        ...rest,
        thenAction: then.steps ? then.steps.map(actionToNode) : null,
      },
    };
  }

  // realtimeAI: stringify tool parameters for UI editing
  if (type === "realtimeAI" && rest.tools) {
    const tools = (rest.tools as Record<string, unknown>[]).map((t) => {
      const params = t.parameters;
      return {
        ...t,
        parameters: typeof params === "object" ? JSON.stringify(params) : params,
      };
    });
    return { id, type, props: { ...rest, tools } };
  }

  return { id, type, props: rest };
}

export function uiToServer(ext: UIExtension): ServerExtension {
  const result: ServerExtension = {
    number: ext.number,
    name: ext.name,
    flow: ext.flow.map(nodeToAction),
  };
  if (ext.onHangup && ext.onHangup.length > 0) {
    result.onHangup = ext.onHangup.map(nodeToAction);
  }
  return result;
}

function nodeToAction(node: UINode): ServerAction {
  const { type, props } = node;

  if (type === "menu" && props.options) {
    const uiOpts = props.options as Record<
      string,
      { label: string; flow: UINode[] }
    >;
    const serverOpts: Record<string, unknown> = {};
    for (const [digit, opt] of Object.entries(uiOpts)) {
      serverOpts[digit] = {
        label: opt.label,
        action:
          opt.flow && opt.flow.length > 0
            ? { type: "sequence", steps: opt.flow.map(nodeToAction) }
            : null,
      };
    }
    return { type, options: serverOpts };
  }

  if (type === "apiCall") {
    const thenNodes = props.thenAction as UINode[] | null;
    return {
      type,
      url: props.url,
      method: props.method,
      thenAction:
        thenNodes && thenNodes.length > 0
          ? { type: "sequence", steps: thenNodes.map(nodeToAction) }
          : null,
    };
  }

  // realtimeAI: parse tool parameters from JSON strings to objects
  if (type === "realtimeAI" && props.tools) {
    const tools = (props.tools as Record<string, unknown>[]).map((t) => {
      let params = t.parameters;
      if (typeof params === "string") {
        try { params = JSON.parse(params); } catch { params = {}; }
      }
      return { ...t, parameters: params };
    });
    return { type, ...props, tools };
  }

  // Generic: spread props
  return { type, ...props };
}

// ─── REST API ───────────────────────────────────────────────────────────────

const BASE = "";

export async function fetchExtensions(): Promise<UIExtension[]> {
  const res = await fetch(`${BASE}/api/extensions`);
  if (!res.ok) throw new Error(`Failed to load extensions: ${res.status}`);
  const data: ServerExtension[] = await res.json();
  return data.map((ext, i) => serverToUI(ext, i));
}

export async function saveExtensions(
  exts: UIExtension[]
): Promise<void> {
  const body = exts.map(uiToServer);
  const res = await fetch(`${BASE}/api/extensions`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: "Unknown error" }));
    throw new Error(
      (err as { error?: string }).error || `Save failed: ${res.status}`
    );
  }
}

export async function fetchStatus(): Promise<StatusData> {
  const res = await fetch(`${BASE}/api/status`);
  return res.json();
}

export async function fetchRegistrations(): Promise<Registration[]> {
  const res = await fetch(`${BASE}/api/registrations`);
  return res.json();
}

export async function fetchCalls(): Promise<CallsData> {
  const res = await fetch(`${BASE}/api/calls`);
  return res.json();
}

export async function hangupCall(callId: string): Promise<void> {
  await fetch(`${BASE}/api/calls/${encodeURIComponent(callId)}/hangup`, {
    method: "POST",
  });
}

// ─── WebSocket ──────────────────────────────────────────────────────────────

export function connectEvents(
  onEvent: (event: SwitchboardEvent) => void
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retryDelay = 1000;

  function connect() {
    if (closed) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/api/events`);

    ws.onopen = () => {
      retryDelay = 1000;
    };

    ws.onmessage = (e) => {
      try {
        const event: SwitchboardEvent = JSON.parse(e.data);
        onEvent(event);
      } catch {
        // ignore malformed messages
      }
    };

    ws.onclose = () => {
      if (!closed) {
        setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 1.5, 10000);
      }
    };
  }

  connect();

  return () => {
    closed = true;
    ws?.close();
  };
}
