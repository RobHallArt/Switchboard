import { useState, useCallback, useRef, useEffect } from "react";
import {
  type UINode,
  type UIExtension,
  type Registration,
  type SwitchboardEvent,
  type StatusData,
  type CallsData,
  genId,
  fetchExtensions,
  saveExtensions,
  fetchStatus,
  fetchRegistrations,
  fetchCalls,
  hangupCall,
  connectEvents,
  uiToServer,
} from "./api";

// ─── Constants ──────────────────────────────────────────────────────────────

const ACTION_TYPES = [
  { type: "playAudio", label: "Play Audio", icon: "\u266A", desc: "Play a sound file" },
  { type: "playTTS", label: "Text to Speech", icon: "\u{1F5E3}", desc: "Speak text aloud" },
  { type: "menu", label: "Menu", icon: "\u2630", desc: "Offer choices via keypad" },
  { type: "apiCall", label: "API Call", icon: "\u2197", desc: "Fetch data from a URL" },
  { type: "oscSend", label: "OSC Send", icon: "\u25C7", desc: "Send an OSC message" },
  { type: "audioBridge", label: "Audio Bridge", icon: "\u21CC", desc: "Bridge audio streams" },
  { type: "realtimeAI", label: "Realtime AI", icon: "\u2727", desc: "AI voice agent" },
  { type: "transfer", label: "Transfer", icon: "\u2192", desc: "Transfer to extension" },
  { type: "hangup", label: "Hang Up", icon: "\u2715", desc: "End the call" },
] as const;

type ActionType = (typeof ACTION_TYPES)[number]["type"];

const NODE_COLORS: Record<string, string> = {
  playAudio: "var(--node-playAudio)",
  playTTS: "var(--node-playTTS)",
  menu: "var(--node-menu)",
  apiCall: "var(--node-apiCall)",
  oscSend: "var(--node-oscSend)",
  audioBridge: "var(--node-audioBridge)",
  realtimeAI: "var(--node-realtimeAI)",
  transfer: "var(--node-transfer)",
  hangup: "var(--node-hangup)",
};

const DEFAULT_PROPS: Record<string, Record<string, unknown>> = {
  playAudio: { src: "" },
  playTTS: { text: "", voice: "", provider: "" },
  menu: {
    options: {
      "1": { label: "Option 1", flow: [] },
      "2": { label: "Option 2", flow: [] },
    },
  },
  apiCall: { url: "", method: "GET", thenAction: null },
  oscSend: { host: "127.0.0.1", port: 9000, address: "/trigger", args: [1] },
  audioBridge: { sourceType: "rtp", port: 5400, host: "", direction: "bidirectional", until: "dtmf" },
  realtimeAI: { provider: "openai", model: "gpt-4o-realtime-preview", voice: "alloy", prompt: "", tools: [] },
  transfer: { extension: "" },
  hangup: {},
};

function createNode(type: string): UINode {
  return { id: genId(), type, props: { ...DEFAULT_PROPS[type] } };
}

// ─── Property Editors ───────────────────────────────────────────────────────

interface PropEditorProps {
  node: UINode;
  onChange: (props: Record<string, unknown>) => void;
  extensions: UIExtension[];
  registrations: Registration[];
}

function PlayAudioProps({ node, onChange }: PropEditorProps) {
  return (
    <div className="prop-group">
      <label>Audio File</label>
      <input
        type="text"
        value={(node.props.src as string) || ""}
        onChange={(e) => onChange({ ...node.props, src: e.target.value })}
        placeholder="./audio/welcome.wav"
      />
    </div>
  );
}

function PlayTTSProps({ node, onChange }: PropEditorProps) {
  const [voices, setVoices] = useState<{ provider: string; voices: string[] } | null>(null);

  useEffect(() => {
    fetch("/api/tts/voices")
      .then((r) => r.json())
      .then(setVoices)
      .catch(() => {});
  }, []);

  return (
    <>
      <div className="prop-group">
        <label>Text</label>
        <textarea
          value={(node.props.text as string) || ""}
          onChange={(e) => onChange({ ...node.props, text: e.target.value })}
          placeholder="Hello, welcome to the exhibition..."
          rows={3}
        />
        <span className="hint">Use {"{response.field}"} for API data</span>
      </div>
      {voices && (
        <div className="prop-group">
          <label>Voice</label>
          <select
            value={(node.props.voice as string) || ""}
            onChange={(e) => onChange({ ...node.props, voice: e.target.value || undefined })}
          >
            <option value="">Default ({voices.voices[0]})</option>
            {voices.voices.map((v) => (
              <option key={v} value={v}>{v}</option>
            ))}
          </select>
          <span className="hint">Provider: {voices.provider}</span>
        </div>
      )}
    </>
  );
}

function MenuProps({ node, onChange }: PropEditorProps) {
  const options = (node.props.options || {}) as Record<string, { label: string; flow: UINode[] }>;
  const keys = Object.keys(options);
  const addOption = () => {
    const next = String(keys.length + 1);
    onChange({ ...node.props, options: { ...options, [next]: { label: `Option ${next}`, flow: [] } } });
  };
  const removeOption = (key: string) => {
    const copy = { ...options };
    delete copy[key];
    onChange({ ...node.props, options: copy });
  };
  const updateOption = (key: string, field: string, val: string) => {
    onChange({ ...node.props, options: { ...options, [key]: { ...options[key], [field]: val } } });
  };
  return (
    <div className="prop-group">
      <label>Menu Options</label>
      {keys.map((k) => (
        <div key={k} className="menu-option-row">
          <span className="digit-badge">{k}</span>
          <input
            type="text"
            value={options[k].label}
            onChange={(e) => updateOption(k, "label", e.target.value)}
            placeholder="Label"
          />
          <button className="btn-micro danger" onClick={() => removeOption(k)}>
            {"✕"}
          </button>
        </div>
      ))}
      <button className="btn-tiny dashed" onClick={addOption}>
        + Add Option
      </button>
    </div>
  );
}

function ApiCallProps({ node, onChange }: PropEditorProps) {
  return (
    <div className="prop-group">
      <label>URL</label>
      <input
        type="text"
        value={(node.props.url as string) || ""}
        onChange={(e) => onChange({ ...node.props, url: e.target.value })}
        placeholder="https://api.example.com/data"
      />
      <label>Method</label>
      <select
        value={(node.props.method as string) || "GET"}
        onChange={(e) => onChange({ ...node.props, method: e.target.value })}
      >
        <option>GET</option>
        <option>POST</option>
        <option>PUT</option>
      </select>
    </div>
  );
}

function OscSendProps({ node, onChange }: PropEditorProps) {
  return (
    <div className="prop-group">
      <label>Host</label>
      <input
        type="text"
        value={(node.props.host as string) || ""}
        onChange={(e) => onChange({ ...node.props, host: e.target.value })}
      />
      <label>Port</label>
      <input
        type="number"
        value={(node.props.port as number) || 0}
        onChange={(e) => onChange({ ...node.props, port: parseInt(e.target.value) || 0 })}
      />
      <label>Address</label>
      <input
        type="text"
        value={(node.props.address as string) || ""}
        onChange={(e) => onChange({ ...node.props, address: e.target.value })}
        placeholder="/trigger"
      />
      <label>Arguments</label>
      <input
        type="text"
        value={Array.isArray(node.props.args) ? (node.props.args as unknown[]).join(", ") : String(node.props.args || "")}
        onChange={(e) => {
          const raw = e.target.value;
          const args = raw.split(",").map((s) => {
            const trimmed = s.trim();
            const n = Number(trimmed);
            return isNaN(n) ? trimmed : n;
          });
          onChange({ ...node.props, args });
        }}
        placeholder="1, hello, 0.5"
      />
    </div>
  );
}

function AudioBridgeProps({ node, onChange }: PropEditorProps) {
  return (
    <div className="prop-group">
      <label>Source Type</label>
      <select
        value={(node.props.sourceType as string) || "rtp"}
        onChange={(e) => onChange({ ...node.props, sourceType: e.target.value })}
      >
        <option value="rtp">RTP Stream</option>
        <option value="udpRaw">Raw UDP PCM</option>
        <option value="websocket">WebSocket</option>
      </select>
      {node.props.sourceType === "websocket" ? (
        <>
          <label>WebSocket URL</label>
          <input
            type="text"
            value={(node.props.host as string) || ""}
            onChange={(e) => onChange({ ...node.props, host: e.target.value })}
            placeholder="ws://localhost:8080/audio"
          />
        </>
      ) : (
        <>
          <label>Port</label>
          <input
            type="number"
            value={(node.props.port as number) || 0}
            onChange={(e) => onChange({ ...node.props, port: parseInt(e.target.value) || 0 })}
          />
          <label>Host (optional)</label>
          <input
            type="text"
            value={(node.props.host as string) || ""}
            onChange={(e) => onChange({ ...node.props, host: e.target.value })}
            placeholder="127.0.0.1"
          />
        </>
      )}
      <label>Direction</label>
      <select
        value={(node.props.direction as string) || "bidirectional"}
        onChange={(e) => onChange({ ...node.props, direction: e.target.value })}
      >
        <option value="bidirectional">Bidirectional</option>
        <option value="receive">Receive only</option>
        <option value="send">Send only</option>
      </select>
      <label>End When</label>
      <select
        value={(node.props.until as string) || "dtmf"}
        onChange={(e) => onChange({ ...node.props, until: e.target.value })}
      >
        <option value="dtmf">Any keypress</option>
        <option value="hangup">Hangup only</option>
        <option value="timeout">Timeout</option>
      </select>
      {node.props.until === "timeout" && (
        <>
          <label>Timeout (seconds)</label>
          <input
            type="number"
            value={(node.props.timeout as number) || 30}
            onChange={(e) => onChange({ ...node.props, timeout: parseInt(e.target.value) || 30 })}
          />
        </>
      )}
    </div>
  );
}

// ─── Tool Action Editors (for realtimeAI tools) ─────────────────────────────

interface ToolActionEditorProps {
  action: Record<string, unknown>;
  onChange: (action: Record<string, unknown>) => void;
}

function ToolActionEditor({ action, onChange }: ToolActionEditorProps) {
  const type = (action.type as string) || "oscSend";
  return (
    <div className="tool-action-editor">
      <select
        value={type}
        onChange={(e) => {
          const t = e.target.value;
          if (t === "oscSend") onChange({ type: t, host: "127.0.0.1", port: 9000, address: "/trigger", args: [] });
          else if (t === "apiCall") onChange({ type: t, url: "", method: "POST" });
          else if (t === "transfer") onChange({ type: t, extension: "" });
          else if (t === "hangup") onChange({ type: t });
        }}
      >
        <option value="oscSend">OSC Send</option>
        <option value="apiCall">API Call</option>
        <option value="transfer">Transfer</option>
        <option value="hangup">Hang Up</option>
      </select>

      {type === "oscSend" && (
        <>
          <div className="tool-action-row">
            <input
              type="text" placeholder="Host"
              value={(action.host as string) || "127.0.0.1"}
              onChange={(e) => onChange({ ...action, host: e.target.value })}
            />
            <input
              type="number" placeholder="Port"
              value={(action.port as number) || 9000}
              onChange={(e) => onChange({ ...action, port: parseInt(e.target.value) || 9000 })}
              style={{ width: "80px" }}
            />
          </div>
          <input
            type="text" placeholder="Address e.g. /light/{tool.state}"
            value={(action.address as string) || ""}
            onChange={(e) => onChange({ ...action, address: e.target.value })}
          />
          <span className="hint">{"Use {tool.param} to insert AI arguments"}</span>
        </>
      )}

      {type === "apiCall" && (
        <>
          <div className="tool-action-row">
            <select
              value={(action.method as string) || "POST"}
              onChange={(e) => onChange({ ...action, method: e.target.value })}
              style={{ width: "80px" }}
            >
              <option value="GET">GET</option>
              <option value="POST">POST</option>
              <option value="PUT">PUT</option>
            </select>
            <input
              type="text" placeholder="URL"
              value={(action.url as string) || ""}
              onChange={(e) => onChange({ ...action, url: e.target.value })}
            />
          </div>
          <span className="hint">{"AI arguments are sent as JSON body"}</span>
        </>
      )}

      {type === "transfer" && (
        <input
          type="text" placeholder="Extension number"
          value={(action.extension as string) || ""}
          onChange={(e) => onChange({ ...action, extension: e.target.value })}
        />
      )}
    </div>
  );
}

// ─── Single Tool Editor ──────────────────────────────────────────────────────

interface ToolEditorProps {
  tool: Record<string, unknown>;
  onChange: (tool: Record<string, unknown>) => void;
  onRemove: () => void;
}

function ToolEditor({ tool, onChange, onRemove }: ToolEditorProps) {
  const [expanded, setExpanded] = useState(true);
  return (
    <div className="tool-card">
      <div className="tool-card-header" onClick={() => setExpanded(!expanded)}>
        <span className="tool-card-name">{(tool.name as string) || "Untitled tool"}</span>
        <span className="tool-card-actions">
          <button className="btn-micro danger" onClick={(e) => { e.stopPropagation(); onRemove(); }}>{"✕"}</button>
        </span>
      </div>
      {expanded && (
        <div className="tool-card-body">
          <input
            type="text" placeholder="Tool name (e.g. turn_on_light)"
            value={(tool.name as string) || ""}
            onChange={(e) => onChange({ ...tool, name: e.target.value })}
          />
          <input
            type="text" placeholder="Description for the AI"
            value={(tool.description as string) || ""}
            onChange={(e) => onChange({ ...tool, description: e.target.value })}
          />
          <label>Parameters (JSON Schema)</label>
          <textarea
            value={(tool.parameters as string) || "{}"}
            onChange={(e) => onChange({ ...tool, parameters: e.target.value })}
            placeholder={'{"type":"object","properties":{"brightness":{"type":"number"}}}'}
            rows={2}
            className="mono"
          />
          <label>Action</label>
          <ToolActionEditor
            action={(tool.action as Record<string, unknown>) || { type: "oscSend", host: "127.0.0.1", port: 9000, address: "/trigger", args: [] }}
            onChange={(action) => onChange({ ...tool, action })}
          />
        </div>
      )}
    </div>
  );
}

// ─── Realtime AI Props ───────────────────────────────────────────────────────

function RealtimeAIProps({ node, onChange }: PropEditorProps) {
  const tools = (node.props.tools || []) as Record<string, unknown>[];

  const addTool = () => {
    onChange({
      ...node.props,
      tools: [...tools, {
        name: "",
        description: "",
        parameters: "{}",
        action: { type: "oscSend", host: "127.0.0.1", port: 9000, address: "/trigger", args: [] },
      }],
    });
  };

  const updateTool = (idx: number, updated: Record<string, unknown>) => {
    const arr = [...tools];
    arr[idx] = updated;
    onChange({ ...node.props, tools: arr });
  };

  const removeTool = (idx: number) => {
    onChange({ ...node.props, tools: tools.filter((_, i) => i !== idx) });
  };

  return (
    <>
      <div className="prop-group">
        <label>Provider</label>
        <select
          value={(node.props.provider as string) || "openai"}
          onChange={(e) => onChange({ ...node.props, provider: e.target.value })}
        >
          <option value="openai">OpenAI</option>
        </select>
      </div>
      <div className="prop-group">
        <label>Model</label>
        <input
          type="text"
          value={(node.props.model as string) || "gpt-4o-realtime-preview"}
          onChange={(e) => onChange({ ...node.props, model: e.target.value })}
        />
      </div>
      <div className="prop-group">
        <label>Voice</label>
        <select
          value={(node.props.voice as string) || "alloy"}
          onChange={(e) => onChange({ ...node.props, voice: e.target.value })}
        >
          {["alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"].map((v) => (
            <option key={v} value={v}>{v}</option>
          ))}
        </select>
      </div>
      <div className="prop-group">
        <label>System Prompt</label>
        <textarea
          value={(node.props.prompt as string) || ""}
          onChange={(e) => onChange({ ...node.props, prompt: e.target.value })}
          placeholder="You are a mysterious guide in an art exhibition..."
          rows={4}
        />
        <span className="hint">{"Use {response.field} for API data"}</span>
      </div>
      <div className="prop-group">
        <label>Tools</label>
        <span className="hint">{"Actions the AI can trigger during the conversation"}</span>
        {tools.map((tool, idx) => (
          <ToolEditor
            key={idx}
            tool={tool}
            onChange={(t) => updateTool(idx, t)}
            onRemove={() => removeTool(idx)}
          />
        ))}
        <button className="btn-add-tool" onClick={addTool}>+ Add Tool</button>
      </div>
    </>
  );
}

function TransferProps({ node, onChange, extensions, registrations }: PropEditorProps) {
  // Registered phones that aren't also flow extensions
  const flowNumbers = new Set(extensions.map((e) => e.number));
  const phoneOnly = registrations.filter((r) => !flowNumbers.has(r.user));

  return (
    <div className="prop-group">
      <label>Transfer To</label>
      <select
        value={(node.props.extension as string) || ""}
        onChange={(e) => onChange({ ...node.props, extension: e.target.value })}
      >
        <option value="">&mdash; select &mdash;</option>
        {extensions.length > 0 && (
          <optgroup label="Flow Extensions">
            {extensions.map((ext) => (
              <option key={ext.id} value={ext.number}>
                {ext.number} &mdash; {ext.name}
              </option>
            ))}
          </optgroup>
        )}
        {phoneOnly.length > 0 && (
          <optgroup label="Registered Phones">
            {phoneOnly.map((r) => (
              <option key={r.aor} value={r.user}>
                {r.user} &mdash; {r.contactAddress}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      <label style={{ marginTop: 8 }}>Or enter number directly</label>
      <input
        type="text"
        placeholder="e.g. 201"
        value={(node.props.extension as string) || ""}
        onChange={(e) => onChange({ ...node.props, extension: e.target.value })}
      />
      <div className="prop-hint">
        Flow extensions are always available. Registered phones are skipped if offline.
      </div>
    </div>
  );
}

const PROP_EDITORS: Record<string, React.FC<PropEditorProps>> = {
  playAudio: PlayAudioProps,
  playTTS: PlayTTSProps,
  menu: MenuProps,
  apiCall: ApiCallProps,
  oscSend: OscSendProps,
  audioBridge: AudioBridgeProps,
  realtimeAI: RealtimeAIProps,
  transfer: TransferProps,
};

// ─── Flow Node Component ────────────────────────────────────────────────────

interface FlowNodeProps {
  node: UINode;
  index: number;
  total: number;
  selected: string | null;
  onSelect: (id: string) => void;
  onRemove: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
}

function FlowNode({ node, index, total, selected, onSelect, onRemove, onMoveUp, onMoveDown }: FlowNodeProps) {
  const meta = ACTION_TYPES.find((a) => a.type === node.type);
  const isSelected = selected === node.id;
  return (
    <div
      className={`flow-node ${isSelected ? "selected" : ""}`}
      style={{ "--node-color": NODE_COLORS[node.type] || "var(--border)" } as React.CSSProperties}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(node.id);
      }}
    >
      <div className="flow-node-header">
        <span className="flow-node-icon">{meta?.icon}</span>
        <span className="flow-node-label">{meta?.label || node.type}</span>
        <span className="flow-node-actions">
          {index > 0 && (
            <button className="btn-micro" onClick={(e) => { e.stopPropagation(); onMoveUp(); }}>{"↑"}</button>
          )}
          {index < total - 1 && (
            <button className="btn-micro" onClick={(e) => { e.stopPropagation(); onMoveDown(); }}>{"↓"}</button>
          )}
          <button className="btn-micro danger" onClick={(e) => { e.stopPropagation(); onRemove(); }}>{"✕"}</button>
        </span>
      </div>
      <div className="flow-node-summary">
        {node.type === "playAudio" && (
          <span className="summary-text">{(node.props.src as string) || "No file set"}</span>
        )}
        {node.type === "playTTS" && (
          <span className="summary-text">
            {((node.props.text as string) || "No text set").slice(0, 60)}
            {(node.props.text as string)?.length > 60 ? "\u2026" : ""}
          </span>
        )}
        {node.type === "oscSend" && (
          <span className="summary-text">
            {node.props.address as string} {"→"} {node.props.host as string}:{node.props.port as number}
          </span>
        )}
        {node.type === "apiCall" && (
          <span className="summary-text">
            {node.props.method as string} {((node.props.url as string) || "No URL").slice(0, 40)}
          </span>
        )}
        {node.type === "audioBridge" && (
          <span className="summary-text">
            {node.props.sourceType as string} {"·"} {node.props.direction as string}
          </span>
        )}
        {node.type === "realtimeAI" && (
          <span className="summary-text">
            {((node.props.prompt as string) || "No prompt set").slice(0, 50)}
            {(node.props.prompt as string)?.length > 50 ? "\u2026" : ""}
          </span>
        )}
        {node.type === "transfer" && (
          <span className="summary-text">{"→"} ext {(node.props.extension as string) || "?"}</span>
        )}
        {node.type === "menu" && (
          <div className="menu-preview">
            {Object.entries((node.props.options || {}) as Record<string, { label: string }>).map(([k, v]) => (
              <span key={k} className="menu-chip">
                <b>{k}</b> {v.label}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Menu Branches ──────────────────────────────────────────────────────────

interface MenuBranchesProps {
  node: UINode;
  selectedNode: string | null;
  onSelect: (id: string) => void;
  extensions: UIExtension[];
  onUpdateNode: (updated: UINode) => void;
}

function MenuBranches({ node, selectedNode, onSelect, extensions, onUpdateNode }: MenuBranchesProps) {
  const options = (node.props.options || {}) as Record<string, { label: string; flow: UINode[] }>;
  return (
    <div className="menu-branches">
      {Object.entries(options).map(([digit, opt]) => (
        <div key={digit} className="menu-branch">
          <div className="branch-header">
            <span className="digit-badge-lg">{digit}</span>
            <span className="branch-label">{opt.label}</span>
          </div>
          <div className="branch-flow">
            <FlowEditor
              flow={opt.flow || []}
              selectedNode={selectedNode}
              onSelect={onSelect}
              extensions={extensions}
              onChange={(newFlow) => {
                const newOptions = { ...options, [digit]: { ...opt, flow: newFlow } };
                onUpdateNode({ ...node, props: { ...node.props, options: newOptions } });
              }}
              nested
            />
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Flow Editor ────────────────────────────────────────────────────────────

interface FlowEditorProps {
  flow: UINode[];
  selectedNode: string | null;
  onSelect: (id: string) => void;
  extensions: UIExtension[];
  onChange: (flow: UINode[]) => void;
  nested?: boolean;
  allowedTypes?: string[];
}

function FlowEditor({ flow, selectedNode, onSelect, extensions, onChange, nested = false, allowedTypes }: FlowEditorProps) {
  const addNode = (type: string) => onChange([...flow, createNode(type)]);
  const removeNode = (idx: number) => onChange(flow.filter((_, i) => i !== idx));
  const moveNode = (idx: number, dir: number) => {
    const arr = [...flow];
    const target = idx + dir;
    if (target < 0 || target >= arr.length) return;
    [arr[idx], arr[target]] = [arr[target], arr[idx]];
    onChange(arr);
  };
  const updateNodeAtIndex = (idx: number, updated: UINode) => {
    const arr = [...flow];
    arr[idx] = updated;
    onChange(arr);
  };

  return (
    <div className={`flow-editor ${nested ? "nested" : ""}`}>
      {flow.length === 0 && (
        <div className="flow-empty">
          {nested ? "Drop actions here" : "Add actions to build this extension\u2019s call flow"}
        </div>
      )}
      {flow.map((node, idx) => (
        <div key={node.id} className="flow-step">
          {idx > 0 && <div className="flow-connector" />}
          <FlowNode
            node={node}
            index={idx}
            total={flow.length}
            selected={selectedNode}
            onSelect={onSelect}
            onRemove={() => removeNode(idx)}
            onMoveUp={() => moveNode(idx, -1)}
            onMoveDown={() => moveNode(idx, 1)}
          />
          {node.type === "menu" && (
            <MenuBranches
              node={node}
              selectedNode={selectedNode}
              onSelect={onSelect}
              extensions={extensions}
              onUpdateNode={(updated) => updateNodeAtIndex(idx, updated)}
            />
          )}
        </div>
      ))}
      <div className="add-node-area">
        <AddNodeButton onAdd={addNode} nested={nested} allowedTypes={allowedTypes} />
      </div>
    </div>
  );
}

// ─── Add Node Button ────────────────────────────────────────────────────────

function AddNodeButton({ onAdd, nested, allowedTypes }: { onAdd: (type: string) => void; nested?: boolean; allowedTypes?: string[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <div className="add-node-wrapper" ref={ref}>
      <button className={`btn-add-node ${nested ? "small" : ""}`} onClick={() => setOpen(!open)}>
        + Add Action
      </button>
      {open && (
        <div className="action-palette">
          {ACTION_TYPES.filter((a) => !allowedTypes || allowedTypes.includes(a.type)).map((a) => (
            <button
              key={a.type}
              className="palette-item"
              style={{ "--ac": NODE_COLORS[a.type] } as React.CSSProperties}
              onClick={() => {
                onAdd(a.type);
                setOpen(false);
              }}
            >
              <span className="palette-icon">{a.icon}</span>
              <div>
                <div className="palette-label">{a.label}</div>
                <div className="palette-desc">{a.desc}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Properties Panel ───────────────────────────────────────────────────────

function PropertiesPanel({
  node,
  extensions,
  registrations,
  onUpdate,
}: {
  node: UINode | null;
  extensions: UIExtension[];
  registrations: Registration[];
  onUpdate: (updated: UINode) => void;
}) {
  if (!node) {
    return (
      <div className="props-panel empty">
        <div className="props-empty-state">
          <span className="props-empty-icon">{"◎"}</span>
          <p>Select an action node to edit its properties</p>
        </div>
      </div>
    );
  }

  const meta = ACTION_TYPES.find((a) => a.type === node.type);
  const Editor = PROP_EDITORS[node.type];

  return (
    <div
      className="props-panel"
      style={{ "--node-color": NODE_COLORS[node.type] || "var(--accent)" } as React.CSSProperties}
    >
      <div className="props-header">
        <span className="props-icon">{meta?.icon}</span>
        <span className="props-title">{meta?.label}</span>
      </div>
      <div className="props-body">
        {Editor ? (
          <Editor
            node={node}
            onChange={(newProps) => onUpdate({ ...node, props: newProps })}
            extensions={extensions}
            registrations={registrations}
          />
        ) : (
          <p className="props-noedit">No configuration needed</p>
        )}
      </div>
    </div>
  );
}

// ─── Phones Page ────────────────────────────────────────────────────────────

function PhonesPage({
  status,
  registrations,
  calls,
  events,
  wsConnected,
  onHangup,
}: {
  status: StatusData | null;
  registrations: Registration[];
  calls: CallsData | null;
  events: SwitchboardEvent[];
  wsConnected: boolean;
  onHangup: (callId: string) => void;
}) {
  const formatTime = (ts: number) => {
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  };

  const formatDuration = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  };

  const formatTTL = (ttl: number) => {
    if (ttl > 3600) return `${Math.floor(ttl / 3600)}h ${Math.floor((ttl % 3600) / 60)}m`;
    if (ttl > 60) return `${Math.floor(ttl / 60)}m ${ttl % 60}s`;
    return `${ttl}s`;
  };

  return (
    <>
      <div className="phones-page">
        {/* Server status summary */}
        <div className="phones-status-bar">
          <div className="phones-status-item">
            <span className={`phones-status-led ${wsConnected ? "on" : ""}`} />
            <span className="phones-status-label">Server</span>
            <span className="phones-status-value">{wsConnected ? "Connected" : "Offline"}</span>
          </div>
          {status && (
            <>
              <div className="phones-status-item">
                <span className="phones-status-label">Uptime</span>
                <span className="phones-status-value">{formatDuration(status.uptime)}</span>
              </div>
              <div className="phones-status-item">
                <span className="phones-status-label">Registrations</span>
                <span className="phones-status-value">{status.registrations}</span>
              </div>
              <div className="phones-status-item">
                <span className="phones-status-label">Active Calls</span>
                <span className="phones-status-value">{status.activeCalls + status.flowSessions}</span>
              </div>
              <div className="phones-status-item">
                <span className="phones-status-label">Flow Extensions</span>
                <span className="phones-status-value">{status.flowExtensions}</span>
              </div>
            </>
          )}
        </div>

        {/* Registered phones */}
        <div className="phones-section">
          <h2 className="phones-section-title">
            <span className="phones-section-icon">{"\u260E"}</span>
            Registered Phones
            <span className="phones-section-count">{registrations.length}</span>
          </h2>
          {registrations.length === 0 ? (
            <div className="phones-empty">
              <div className="phones-empty-icon">{"\u260E"}</div>
              <p>No phones registered</p>
              <p className="phones-empty-hint">
                Configure a SIP phone to register with this server
              </p>
            </div>
          ) : (
            <div className="phones-grid">
              {registrations.map((r) => {
                // Find active calls involving this phone
                const phoneCalls = calls?.proxyCalls.filter(
                  (c) => c.callerUri.includes(r.user) || c.calleeUri.includes(r.user)
                ) || [];
                const isOnCall = phoneCalls.length > 0;
                const timeSinceReg = Math.floor((Date.now() - r.registeredAt) / 1000);

                return (
                  <div key={r.aor} className={`phone-card ${isOnCall ? "on-call" : ""}`}>
                    <div className="phone-card-header">
                      <div className="phone-card-led-wrap">
                        <span className={`phone-card-led ${isOnCall ? "call" : "online"}`} />
                      </div>
                      <div className="phone-card-id">
                        <span className="phone-card-user">{r.user}</span>
                        <span className="phone-card-status">
                          {isOnCall ? "On Call" : "Idle"}
                        </span>
                      </div>
                    </div>
                    <div className="phone-card-details">
                      <div className="phone-card-row">
                        <span className="phone-card-label">Address</span>
                        <span className="phone-card-value">{r.contactAddress}:{r.contactPort}</span>
                      </div>
                      <div className="phone-card-row">
                        <span className="phone-card-label">Contact</span>
                        <span className="phone-card-value phone-card-uri">{r.contactUri}</span>
                      </div>
                      <div className="phone-card-row">
                        <span className="phone-card-label">Registered</span>
                        <span className="phone-card-value">{formatDuration(timeSinceReg)} ago</span>
                      </div>
                      <div className="phone-card-row">
                        <span className="phone-card-label">TTL</span>
                        <span className="phone-card-value">
                          <span className={`ttl-bar-wrap`}>
                            <span
                              className={`ttl-bar ${r.ttl < 60 ? "low" : r.ttl < 300 ? "med" : ""}`}
                              style={{ width: `${Math.min(100, (r.ttl / 3600) * 100)}%` }}
                            />
                          </span>
                          {formatTTL(r.ttl)}
                        </span>
                      </div>
                    </div>
                    {phoneCalls.length > 0 && (
                      <div className="phone-card-calls">
                        {phoneCalls.map((c) => (
                          <div key={c.callId} className="phone-card-call">
                            <span className="phone-call-icon">{"\u{1F4DE}"}</span>
                            <span className="phone-call-info">
                              {c.callerUri.includes(r.user) ? `\u2192 ${c.calleeUri}` : `\u2190 ${c.callerUri}`}
                            </span>
                            <span className="phone-call-state">{c.state}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Active calls */}
        <div className="phones-section">
          <h2 className="phones-section-title">
            <span className="phones-section-icon">{"\u{1F4DE}"}</span>
            Active Calls
            <span className="phones-section-count">{calls ? calls.total : 0}</span>
          </h2>
          {(!calls || calls.total === 0) ? (
            <div className="phones-empty" style={{ padding: "24px" }}>
              <p>No active calls</p>
            </div>
          ) : (
            <div className="calls-table">
              <div className="calls-table-header">
                <span>Call ID</span>
                <span>State</span>
                <span>Caller</span>
                <span>Callee</span>
                <span>Started</span>
                <span></span>
              </div>
              {calls.proxyCalls.map((c) => (
                <div key={c.callId} className="calls-table-row">
                  <span className="call-id-cell">{c.callId.slice(0, 16)}{"…"}</span>
                  <span>
                    <span className={`call-state-badge ${c.state}`}>{c.state}</span>
                  </span>
                  <span className="call-uri-cell">{c.callerUri}</span>
                  <span className="call-uri-cell">{c.calleeUri}</span>
                  <span>{formatTime(c.createdAt)}</span>
                  <span>
                    <button
                      className="btn-tiny danger"
                      onClick={() => onHangup(c.callId)}
                    >
                      Hangup
                    </button>
                  </span>
                </div>
              ))}
              {calls.flowSessionCount > 0 && (
                <div className="calls-table-row flow-row">
                  <span className="call-id-cell">Flow Sessions</span>
                  <span>
                    <span className="call-state-badge confirmed">active</span>
                  </span>
                  <span className="call-uri-cell" style={{ gridColumn: "span 2" }}>
                    {calls.flowSessionCount} session{calls.flowSessionCount !== 1 ? "s" : ""} running
                  </span>
                  <span></span>
                  <span></span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Event feed in right panel */}
      <div className="phones-events-panel">
        <div className="phones-events-header">
          <span className="live-pulse" />
          Live Event Feed
        </div>
        <div className="phones-events-list">
          {events.length === 0 && (
            <div className="phones-events-empty">{"Waiting for events…"}</div>
          )}
          {events.map((ev, i) => (
            <div className="phones-event-item" key={`${ev.timestamp}-${i}`}>
              <span className="phones-event-time">{formatTime(ev.timestamp)}</span>
              <span className={`phones-event-type ${ev.type.replace(":", "-")}`}>
                {ev.type}
              </span>
              <span className="phones-event-data">
                {Object.entries(ev.data)
                  .map(([k, v]) => `${k}=${String(v)}`)
                  .join(" ")}
              </span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

// ─── Export Modal ────────────────────────────────────────────────────────────

function ExportModal({ extensions, onClose }: { extensions: UIExtension[]; onClose: () => void }) {
  const exportData = extensions.map(uiToServer);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Export Configuration</h3>
          <button className="btn-micro" onClick={onClose}>
            {"✕"}
          </button>
        </div>
        <pre className="export-json">{JSON.stringify(exportData, null, 2)}</pre>
        <button
          className="btn btn-save"
          style={{ width: "100%" }}
          onClick={() => navigator.clipboard?.writeText(JSON.stringify(exportData, null, 2))}
        >
          Copy to Clipboard
        </button>
      </div>
    </div>
  );
}

// ─── Main App ───────────────────────────────────────────────────────────────

export default function App() {
  // ── State ──
  const [extensions, setExtensions] = useState<UIExtension[]>([]);
  const [activeExt, setActiveExt] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [showExport, setShowExport] = useState(false);
  const [view, setView] = useState<"flows" | "phones">("flows");

  // Live state
  const [status, setStatus] = useState<StatusData | null>(null);
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [calls, setCalls] = useState<CallsData | null>(null);
  const [events, setEvents] = useState<SwitchboardEvent[]>([]);
  const [wsConnected, setWsConnected] = useState(false);

  const ext = extensions.find((e) => e.id === activeExt) || null;

  // ── Load extensions on mount ──
  useEffect(() => {
    fetchExtensions()
      .then((exts) => {
        setExtensions(exts);
        if (exts.length > 0) setActiveExt(exts[0].id);
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });
  }, []);

  // ── Periodic status + registration polling ──
  useEffect(() => {
    if (loading || error) return;

    const poll = () => {
      fetchStatus().then(setStatus).catch(() => {});
      fetchRegistrations().then(setRegistrations).catch(() => {});
      fetchCalls().then(setCalls).catch(() => {});
    };

    poll();
    const timer = setInterval(poll, 5000);
    return () => clearInterval(timer);
  }, [loading, error]);

  // ── WebSocket events ──
  useEffect(() => {
    if (loading || error) return;

    const cleanup = connectEvents((event) => {
      setWsConnected(true);
      setEvents((prev) => [event, ...prev].slice(0, 50));

      // Refresh registrations on registration events
      if (event.type === "registration") {
        fetchRegistrations().then(setRegistrations).catch(() => {});
      }
      // Refresh status + calls on call events
      if (event.type === "call:start" || event.type === "call:end") {
        fetchStatus().then(setStatus).catch(() => {});
        fetchCalls().then(setCalls).catch(() => {});
      }
    });

    return cleanup;
  }, [loading, error]);

  // ── Warn on unsaved changes ──
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  // ── Node helpers ──
  const findNode = useCallback((flow: UINode[], id: string): UINode | null => {
    for (const node of flow) {
      if (node.id === id) return node;
      if (node.type === "menu") {
        for (const opt of Object.values(
          (node.props.options || {}) as Record<string, { flow: UINode[] }>
        )) {
          if (opt.flow) {
            const found = findNode(opt.flow, id);
            if (found) return found;
          }
        }
      }
    }
    return null;
  }, []);

  const updateNodeDeep = useCallback((flow: UINode[], id: string, updated: UINode): UINode[] => {
    return flow.map((node) => {
      if (node.id === id) return updated;
      if (node.type === "menu") {
        const opts = (node.props.options || {}) as Record<string, { label: string; flow: UINode[] }>;
        const newOpts: Record<string, { label: string; flow: UINode[] }> = {};
        for (const [k, v] of Object.entries(opts)) {
          newOpts[k] = v.flow ? { ...v, flow: updateNodeDeep(v.flow, id, updated) } : v;
        }
        return { ...node, props: { ...node.props, options: newOpts } };
      }
      return node;
    });
  }, []);

  const currentSelectedNode = ext
    ? (findNode(ext.flow, selectedNode || "") || findNode(ext.onHangup, selectedNode || ""))
    : null;

  // ── Extension operations ──
  const updateFlow = (newFlow: UINode[]) => {
    setExtensions((exts) => exts.map((e) => (e.id === activeExt ? { ...e, flow: newFlow } : e)));
    setDirty(true);
  };

  const updateOnHangupFlow = (newFlow: UINode[]) => {
    setExtensions((exts) => exts.map((e) => (e.id === activeExt ? { ...e, onHangup: newFlow } : e)));
    setDirty(true);
  };

  const updateSelectedNode = (updated: UINode) => {
    if (!ext || !selectedNode) return;
    // Check main flow first, then onHangup
    if (findNode(ext.flow, selectedNode)) {
      const newFlow = updateNodeDeep(ext.flow, selectedNode, updated);
      updateFlow(newFlow);
    } else if (findNode(ext.onHangup, selectedNode)) {
      const newFlow = updateNodeDeep(ext.onHangup, selectedNode, updated);
      updateOnHangupFlow(newFlow);
    }
  };

  const updateExtMeta = (field: string, value: string) => {
    setExtensions((exts) => exts.map((e) => (e.id === activeExt ? { ...e, [field]: value } : e)));
    setDirty(true);
  };

  const addExtension = () => {
    const num = String(100 + extensions.length * 100);
    const newExt: UIExtension = { id: genId(), number: num, name: "New Extension", flow: [], onHangup: [] };
    setExtensions([...extensions, newExt]);
    setActiveExt(newExt.id);
    setDirty(true);
  };

  const removeExtension = (id: string) => {
    if (extensions.length <= 1) return;
    const filtered = extensions.filter((e) => e.id !== id);
    setExtensions(filtered);
    if (activeExt === id) setActiveExt(filtered[0].id);
    setDirty(true);
  };

  // ── Save ──
  const handleSave = async () => {
    setSaveState("saving");
    try {
      await saveExtensions(extensions);
      setSaveState("saved");
      setDirty(false);
      setTimeout(() => setSaveState("idle"), 2000);
    } catch (err: unknown) {
      setSaveState("error");
      setTimeout(() => setSaveState("idle"), 3000);
    }
  };

  // ── Render ──

  if (loading) {
    return (
      <div className="app loading">
        <div className="topbar-brand">
          <span className="topbar-brand-icon">{"\u260F"}</span> SWITCHBOARD
        </div>
        <div className="loading-text">Connecting</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="app loading">
        <div className="topbar-brand">
          <span className="topbar-brand-icon">{"\u260F"}</span> SWITCHBOARD
        </div>
        <div className="error-banner">{error}</div>
        <button
          className="btn btn-secondary"
          style={{ marginTop: 12 }}
          onClick={() => {
            setError(null);
            setLoading(true);
            setExtensions([]);
            fetchExtensions()
              .then((exts) => {
                setExtensions(exts);
                if (exts.length > 0) setActiveExt(exts[0].id);
                setLoading(false);
              })
              .catch((err) => {
                setError(err.message);
                setLoading(false);
              });
          }}
        >
          Retry
        </button>
        <button
          className="btn btn-secondary"
          style={{ marginTop: 8 }}
          onClick={() => {
            setError(null);
            setLoading(false);
            const ext: UIExtension = { id: genId(), number: "100", name: "Main Line", flow: [], onHangup: [] };
            setExtensions([ext]);
            setActiveExt(ext.id);
          }}
        >
          Start Offline
        </button>
      </div>
    );
  }

  return (
    <div className="app">
      {/* ── Top Bar ── */}
      <div className="topbar">
        <div className="topbar-left">
          <div className="topbar-brand">
            <span className="topbar-brand-icon">{"\u260F"}</span> SWITCHBOARD
          </div>
          <nav className="topbar-nav">
            <button
              className={`topbar-nav-btn ${view === "flows" ? "active" : ""}`}
              onClick={() => setView("flows")}
            >
              Flows
            </button>
            <button
              className={`topbar-nav-btn ${view === "phones" ? "active" : ""}`}
              onClick={() => setView("phones")}
            >
              Phones
              {registrations.length > 0 && (
                <span className="topbar-nav-badge">{registrations.length}</span>
              )}
            </button>
          </nav>
        </div>
        <div className="topbar-right">
          <div className="topbar-status">
            <span className="status-indicator">
              <span className={`status-dot ${wsConnected ? "" : "inactive"}`} />
              {wsConnected ? "Live" : "Offline"}
            </span>
            {status && (
              <>
                <span className="status-indicator">
                  <span className={`status-dot ${status.registrations > 0 ? "" : "inactive"}`} />
                  {status.registrations} phone{status.registrations !== 1 ? "s" : ""}
                </span>
                <span className="status-indicator">
                  <span className={`status-dot ${status.activeCalls > 0 ? "warn" : "inactive"}`} />
                  {status.activeCalls + status.flowSessions} call{status.activeCalls + status.flowSessions !== 1 ? "s" : ""}
                </span>
              </>
            )}
          </div>
          <button className="btn btn-secondary" onClick={() => setShowExport(true)}>
            Export
          </button>
          <button className={`btn btn-save ${saveState}`} onClick={handleSave} disabled={saveState === "saving"}>
            {saveState === "saving" && "Saving\u2026"}
            {saveState === "saved" && "\u2713 Saved"}
            {saveState === "error" && "Error"}
            {saveState === "idle" && (
              <>
                Save{dirty && <span className="dirty-dot" />}
              </>
            )}
          </button>
        </div>
      </div>

      {view === "flows" ? (
        <>
          {/* ── Sidebar ── */}
          <div className="sidebar">
            <div className="sidebar-section">
              Extensions
              <button className="btn-icon" onClick={addExtension} title="Add extension">
                +
              </button>
            </div>
            <div className="ext-list">
              {extensions.map((e) => (
                <div
                  key={e.id}
                  className={`ext-item ${activeExt === e.id ? "active" : ""}`}
                  onClick={() => {
                    setActiveExt(e.id);
                    setSelectedNode(null);
                  }}
                >
                  <div className="ext-number">{e.number}</div>
                  <div className="ext-name">{e.name}</div>
                  {extensions.length > 1 && (
                    <button
                      className="ext-remove"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        removeExtension(e.id);
                      }}
                    >
                      {"\u2715"}
                    </button>
                  )}
                </div>
              ))}
            </div>

            {/* ── Live Panel ── */}
            <div className="sidebar-live">
              <div className="live-header">
                <span className="live-pulse" />
                Phones Online
              </div>
              {registrations.length === 0 && (
                <div className="live-reg" style={{ color: "var(--text-muted)" }}>
                  No phones registered
                </div>
              )}
              {registrations.map((r) => (
                <div className="live-reg" key={r.aor}>
                  <span className="reg-dot" />
                  <span className="reg-user">{r.user}</span>
                  <span>{r.contactAddress}</span>
                </div>
              ))}

              {events.length > 0 && (
                <>
                  <div className="live-header" style={{ marginTop: 8 }}>
                    <span className="live-pulse" />
                    Events
                  </div>
                  {events.slice(0, 12).map((ev, i) => (
                    <div className="live-event" key={`${ev.timestamp}-${i}`}>
                      <span className={`live-event-type ${ev.type.replace(":", "-")}`}>
                        {ev.type}
                      </span>
                      <span>
                        {String(ev.data.user || ev.data.caller || ev.data.digit || ev.data.callId || "")}
                      </span>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>

          {/* ── Canvas ── */}
          <div className="canvas" onClick={() => setSelectedNode(null)}>
            {ext && (
              <>
                <div className="canvas-header">
                  <input
                    className="ext-number-input"
                    value={ext.number}
                    onChange={(e) => updateExtMeta("number", e.target.value)}
                  />
                  <input
                    className="ext-name-input"
                    value={ext.name}
                    onChange={(e) => updateExtMeta("name", e.target.value)}
                  />
                </div>
                <FlowEditor
                  flow={ext.flow}
                  selectedNode={selectedNode}
                  onSelect={setSelectedNode}
                  extensions={extensions}
                  onChange={updateFlow}
                />

                <div className="canvas-section-divider">
                  <span className="section-label">On Hang Up</span>
                  <span className="section-hint">Actions to run after the call ends (no audio)</span>
                </div>

                <FlowEditor
                  flow={ext.onHangup}
                  selectedNode={selectedNode}
                  onSelect={setSelectedNode}
                  extensions={extensions}
                  onChange={updateOnHangupFlow}
                  allowedTypes={["oscSend", "apiCall"]}
                />
              </>
            )}
            {!ext && extensions.length === 0 && (
              <div className="flow-empty">
                No extensions yet. Click + in the sidebar to create one.
              </div>
            )}
          </div>

          {/* ── Properties ── */}
          <PropertiesPanel
            node={currentSelectedNode}
            extensions={extensions}
            registrations={registrations}
            onUpdate={updateSelectedNode}
          />
        </>
      ) : (
        <PhonesPage
          status={status}
          registrations={registrations}
          calls={calls}
          events={events}
          wsConnected={wsConnected}
          onHangup={async (callId) => {
            await hangupCall(callId);
            fetchCalls().then(setCalls).catch(() => {});
            fetchStatus().then(setStatus).catch(() => {});
          }}
        />
      )}

      {/* ── Export Modal ── */}
      {showExport && <ExportModal extensions={extensions} onClose={() => setShowExport(false)} />}
    </div>
  );
}
