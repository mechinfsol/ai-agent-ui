"use client";

import { useState, useRef, useEffect, useCallback } from "react";

type Role = "user" | "assistant";

interface Attachment {
  name: string;
  mimeType: string;
  data: string;
  kind: "image" | "pdf" | "text";
}

interface Message {
  role: Role;
  content: string;
  ts: number;
  model?: string;
  attachments?: Attachment[];
}

interface Chat {
  id: string;
  title: string;
  messages: Message[];
  model: string;
}

const MODELS = [
  { group: "Anthropic", value: "claude-sonnet-4-6",        label: "Claude Sonnet 4.6" },
  { group: "Anthropic", value: "claude-opus-4-8",          label: "Claude Opus 4.8"   },
  { group: "Anthropic", value: "claude-haiku-4-5-20251001",label: "Claude Haiku 4.5"  },
  { group: "OpenAI",    value: "gpt-4o",                   label: "GPT-4o"            },
  { group: "OpenAI",    value: "gpt-4o-mini",              label: "GPT-4o Mini"       },
  { group: "OpenAI",    value: "o3-mini",                  label: "o3 Mini"           },
  { group: "Google",    value: "gemini-2.0-flash",         label: "Gemini 2.0 Flash"  },
  { group: "Google",    value: "gemini-2.5-pro",           label: "Gemini 2.5 Pro"    },
];

// Cost per 1M tokens [input, output]
const MODEL_PRICING: Record<string, [number, number]> = {
  "claude-sonnet-4-6":         [3,    15  ],
  "claude-opus-4-8":           [15,   75  ],
  "claude-haiku-4-5-20251001": [0.80, 4   ],
  "gpt-4o":                    [2.50, 10  ],
  "gpt-4o-mini":               [0.15, 0.60],
  "o3-mini":                   [1.10, 4.40],
  "gemini-2.0-flash":          [0.075,0.30],
  "gemini-2.5-pro":            [1.25, 10  ],
};

const PROVIDER_META: Record<string, { icon: string; color: string; bg: string }> = {
  Anthropic: { icon: "🤖", color: "#a78bfa", bg: "rgba(124,109,240,.15)" },
  OpenAI:    { icon: "✦",  color: "#34d399", bg: "rgba(52,211,153,.15)"  },
  Google:    { icon: "✦",  color: "#60a5fa", bg: "rgba(96,165,250,.15)"  },
};

function modelMeta(modelValue: string) {
  const m = MODELS.find((x) => x.value === modelValue) ?? MODELS[0];
  const p = PROVIDER_META[m.group] ?? PROVIDER_META.Anthropic;
  return { ...m, ...p };
}

const SUGGESTIONS = ["Write a Python script", "Explain quantum computing", "Help me debug my code", "Summarize a topic"];

function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2); }
function formatTime(ts: number) { return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
function escHtml(s: string) { return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }

function formatContent(text: string) {
  text = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_,_l,code) =>
    `<pre style="background:#111118;border:1px solid var(--border);border-radius:8px;padding:12px 14px;margin:8px 0;overflow-x:auto;font-size:12.5px;font-family:Consolas,monospace"><code>${escHtml(code.trim())}</code></pre>`);
  text = text.replace(/`([^`]+)`/g, `<code style="background:rgba(255,255,255,.08);padding:2px 5px;border-radius:4px;font-family:monospace;font-size:12.5px">$1</code>`);
  text = text.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/\*(.+?)\*/g, "<em>$1</em>");
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, `<a href="$2" target="_blank" style="color:var(--accent2)">$1</a>`);
  return text;
}

// Rough token estimate: ~4 chars per token
function estimateTokens(text: string) { return Math.ceil(text.length / 4); }

function calcSessionCost(messages: Message[], model: string) {
  const [inPrice, outPrice] = MODEL_PRICING[model] ?? [0, 0];
  let inTok = 0, outTok = 0;
  for (const m of messages) {
    const tok = estimateTokens(m.content);
    if (m.role === "user") inTok += tok;
    else outTok += tok;
  }
  const cost = (inTok * inPrice + outTok * outPrice) / 1_000_000;
  return { inTok, outTok, cost };
}

function formatCost(n: number) {
  if (n < 0.001) return "<$0.001";
  if (n < 0.01)  return `$${n.toFixed(4)}`;
  return `$${n.toFixed(3)}`;
}

function fileKind(mime: string): Attachment["kind"] {
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf") return "pdf";
  return "text";
}

// Resize + compress an image to fit within maxPx on the longest side,
// then JPEG-compress at the given quality. Returns a base64 string.
function compressImage(file: File, maxPx = 1568, quality = 0.82): Promise<{ data: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxPx || height > maxPx) {
        if (width >= height) { height = Math.round((height * maxPx) / width); width = maxPx; }
        else                 { width = Math.round((width  * maxPx) / height); height = maxPx; }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      canvas.getContext("2d")!.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      resolve({ data: dataUrl.split(",")[1], mimeType: "image/jpeg" });
    };
    img.onerror = reject;
    img.src = url;
  });
}

export default function Home() {
  const [chats, setChats]           = useState<Chat[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [input, setInput]           = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [streaming, setStreaming]   = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [model, setModel]           = useState(MODELS[0].value);
  const [systemPrompt, setSystemPrompt] = useState(
    "You are a helpful, harmless, and honest AI assistant. Be concise but thorough. When writing code, prefer clean and readable solutions."
  );
  const [maxTokens, setMaxTokens]   = useState(2048);
  const [configOpen, setConfigOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [copied, setCopied]         = useState<number | null>(null);
  const [search, setSearch]         = useState("");
  const [dragOver, setDragOver]     = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef    = useRef<HTMLTextAreaElement>(null);
  const fileInputRef   = useRef<HTMLInputElement>(null);

  // ── Init ──
  useEffect(() => {
    const saved = localStorage.getItem("ai_chats");
    if (saved) {
      const parsed: Chat[] = JSON.parse(saved);
      setChats(parsed);
      if (parsed.length) {
        setActiveChatId(parsed[0].id);
        if (parsed[0].model) setModel(parsed[0].model);
      }
    } else {
      const id = uid();
      setChats([{ id, title: "New Conversation", messages: [], model: MODELS[0].value }]);
      setActiveChatId(id);
    }
  }, []);

  useEffect(() => {
    if (chats.length) localStorage.setItem("ai_chats", JSON.stringify(chats));
  }, [chats]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chats, streamingText]);

  const activeChat  = chats.find((c) => c.id === activeChatId);
  const messages    = activeChat?.messages ?? [];

  // Session cost for active chat
  const { inTok, outTok, cost } = calcSessionCost(messages, model);
  // Add live input estimate
  const liveInTok   = inTok + estimateTokens(input);

  // Filtered sidebar chats
  const filteredChats = search.trim()
    ? chats.filter((c) =>
        c.messages.length > 0 &&
        (c.title.toLowerCase().includes(search.toLowerCase()) ||
         c.messages.some((m) => m.content.toLowerCase().includes(search.toLowerCase())))
      )
    : chats.filter((c) => c.messages.length > 0);

  // ── Chat management ──
  const newChat = useCallback(() => {
    const id = uid();
    setChats((prev) => [{ id, title: "New Conversation", messages: [], model }, ...prev]);
    setActiveChatId(id);
    setAttachments([]);
  }, [model]);

  const switchChat = useCallback((id: string) => {
    setActiveChatId(id);
    setAttachments([]);
    const chat = chats.find((c) => c.id === id);
    if (chat?.model) setModel(chat.model);
  }, [chats]);

  const deleteChat = useCallback((e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setChats((prev) => {
      const next = prev.filter((c) => c.id !== id);
      if (activeChatId === id) {
        const nextChat = next.find(c => c.messages.length > 0) ?? next[0];
        setActiveChatId(nextChat?.id ?? null);
        if (nextChat?.model) setModel(nextChat.model);
        if (!next.length) {
          const newId = uid();
          setTimeout(() => {
            setChats([{ id: newId, title: "New Conversation", messages: [], model: MODELS[0].value }]);
            setActiveChatId(newId);
          }, 0);
        }
      }
      return next;
    });
  }, [activeChatId, model]);

  // ── File handling ──
  const processFile = useCallback(async (file: File): Promise<Attachment> => {
    const kind = fileKind(file.type);

    if (kind === "image") {
      // Compress + resize client-side so large photos don't blow the request limit
      const { data, mimeType } = await compressImage(file);
      return { name: file.name, mimeType, data, kind };
    }

    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      if (kind === "pdf") {
        reader.onload = () => {
          const base64 = (reader.result as string).split(",")[1];
          resolve({ name: file.name, mimeType: file.type, data: base64, kind });
        };
        reader.readAsDataURL(file);
      } else {
        reader.onload = () => resolve({ name: file.name, mimeType: file.type, data: reader.result as string, kind: "text" });
        reader.readAsText(file);
      }
      reader.onerror = reject;
    });
  }, []);

  const addFiles = useCallback(async (files: FileList | File[]) => {
    const arr = Array.from(files).slice(0, 5);
    const processed = await Promise.all(arr.map(processFile));
    setAttachments((prev) => [...prev, ...processed].slice(0, 5));
  }, [processFile]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  }, [addFiles]);

  // ── Send message ──
  const send = useCallback(async (text?: string) => {
    const content = (text ?? input).trim();
    if ((!content && attachments.length === 0) || streaming) return;

    setInput("");
    setAttachments([]);
    if (textareaRef.current) textareaRef.current.style.height = "auto";

    let chatId = activeChatId;
    if (!chatId) {
      const id = uid();
      setChats((prev) => [{ id, title: "New Conversation", messages: [], model }, ...prev]);
      setActiveChatId(id);
      chatId = id;
    }

    const userMsg: Message = { role: "user", content, ts: Date.now(), attachments: attachments.length ? attachments : undefined };

    let previousMessages: Message[] = [];
    setChats((prev) => prev.map((c) => {
      if (c.id !== chatId) return c;
      previousMessages = c.messages;
      const msgs = [...c.messages, userMsg];
      const title = c.messages.length === 0
        ? (content || attachments[0]?.name || "New Conversation").slice(0, 40)
        : c.title;
      return { ...c, title, messages: msgs, model };
    }));

    setStreaming(true);
    setStreamingText("");

    const apiMessages = [...previousMessages, userMsg].map((m) => ({
      role: m.role,
      content: m.content,
      attachments: m.attachments,
    }));

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: apiMessages, model, system: systemPrompt, maxTokens }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let full = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const line of decoder.decode(value).split("\n")) {
          if (line.startsWith("data: ")) {
            const data = line.slice(6);
            if (data === "[DONE]") break;
            try { const { text } = JSON.parse(data); full += text; setStreamingText(full); } catch { /* partial */ }
          }
        }
      }

      const agentMsg: Message = { role: "assistant", content: full, ts: Date.now(), model };
      const updatedMessages = [...apiMessages, { role: "assistant" as Role, content: full }];

      setChats((prev) => prev.map((c) =>
        c.id === chatId ? { ...c, messages: [...c.messages, agentMsg] } : c
      ));

      fetch("/api/title", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: updatedMessages }),
      }).then(r => r.json()).then(({ title }) => {
        if (title) setChats((prev) => prev.map((c) => c.id === chatId ? { ...c, title } : c));
      }).catch(() => {});

    } catch (e: unknown) {
      setChats((prev) => prev.map((c) =>
        c.id === chatId ? { ...c, messages: [...c.messages, { role: "assistant", content: `⚠️ Error: ${(e as Error).message}`, ts: Date.now(), model }] } : c
      ));
    } finally {
      setStreaming(false);
      setStreamingText("");
    }
  }, [input, attachments, streaming, activeChatId, model, systemPrompt, maxTokens]);

  const handleKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  };
  const autoResize = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 200) + "px";
  };
  const copyMsg = (content: string, idx: number) => {
    navigator.clipboard.writeText(content).then(() => { setCopied(idx); setTimeout(() => setCopied(null), 1500); });
  };
  const clearChat = () => setChats((prev) => prev.map((c) => c.id === activeChatId ? { ...c, messages: [] } : c));

  return (
    <div style={{ display: "flex", height: "100vh", overflow: "hidden", background: "var(--bg)", color: "var(--text)" }}>

      {/* ── Sidebar ── */}
      <aside style={{ width: sidebarOpen ? "260px" : "0", overflow: "hidden", background: "var(--surface)", borderRight: "1px solid var(--border)", display: "flex", flexDirection: "column", flexShrink: 0, transition: "width .25s ease" }}>

        {/* Logo + New Chat */}
        <div style={{ padding: "20px 16px 12px", borderBottom: "1px solid var(--border)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, fontWeight: 700, fontSize: 17 }}>
            <div style={{ width: 32, height: 32, background: "linear-gradient(135deg,var(--accent),var(--accent2))", borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16 }}>🤖</div>
            AI Agent
          </div>
          <button onClick={newChat} style={{ marginTop: 12, width: "100%", padding: "8px 12px", background: "var(--accent)", color: "#fff", border: "none", borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: "pointer", display: "flex", alignItems: "center", gap: 6 }}>
            <span>＋</span> New chat
          </button>
        </div>

        {/* Search */}
        <div style={{ padding: "10px 12px 4px" }}>
          <div className="search-wrap">
            <span className="search-icon">🔍</span>
            <input
              className="search-input"
              placeholder="Search conversations…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {/* Chat list */}
        {filteredChats.length > 0 && (
          <div style={{ padding: "8px 12px 4px", fontSize: 11, fontWeight: 600, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".8px" }}>
            {search ? "Results" : "Recent"}
          </div>
        )}
        {search && filteredChats.length === 0 && (
          <div style={{ padding: "12px 16px", fontSize: 12, color: "var(--muted)", textAlign: "center" }}>No results found</div>
        )}

        <div style={{ flex: 1, overflowY: "auto", padding: "0 8px" }}>
          {filteredChats.map((c) => {
            const meta = modelMeta(c.model || MODELS[0].value);
            return (
              <div key={c.id} onClick={() => switchChat(c.id)} className="chat-item-row" style={{ padding: "9px 10px", borderRadius: 8, cursor: "pointer", background: c.id === activeChatId ? "var(--surface2)" : "transparent", marginBottom: 2, transition: "background .15s", display: "flex", alignItems: "flex-start", gap: 6, position: "relative" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, color: c.id === activeChatId ? "var(--text)" : "var(--muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {c.title}
                  </div>
                  {c.model && (
                    <div style={{ marginTop: 3, display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10, fontWeight: 600, padding: "2px 6px", borderRadius: 10, background: meta.bg, color: meta.color }}>
                      {meta.icon} {meta.label}
                    </div>
                  )}
                </div>
                <button onClick={(e) => deleteChat(e, c.id)} className="delete-btn" title="Delete" style={{ flexShrink: 0, background: "transparent", border: "none", color: "var(--muted)", cursor: "pointer", fontSize: 13, padding: "2px 4px", borderRadius: 4, lineHeight: 1, opacity: 0, transition: "opacity .15s, color .15s" }}>✕</button>
              </div>
            );
          })}
        </div>

        {/* Model picker */}
        <div style={{ padding: 12, borderTop: "1px solid var(--border)" }}>
          <label style={{ fontSize: 11, color: "var(--muted)", fontWeight: 600, display: "block", marginBottom: 6 }}>MODEL</label>
          <select value={model} onChange={(e) => setModel(e.target.value)} style={{ width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "7px 10px", color: "var(--text)", fontSize: 12, cursor: "pointer", outline: "none" }}>
            {["Anthropic", "OpenAI", "Google"].map((group) => (
              <optgroup key={group} label={group}>
                {MODELS.filter((m) => m.group === group).map((m) => (
                  <option key={m.value} value={m.value} style={{ background: "var(--surface)" }}>{m.label}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
      </aside>

      {/* ── Main ── */}
      <main style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>

        {/* Topbar */}
        <div style={{ padding: "14px 20px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, background: "var(--surface)", flexShrink: 0 }}>
          <button onClick={() => setSidebarOpen(v => !v)} style={iconBtnStyle} title="Toggle sidebar">☰</button>
          <span style={{ fontSize: 15, fontWeight: 600 }}>{activeChat?.title ?? "New Conversation"}</span>
          {activeChat?.model && (() => {
            const meta = modelMeta(activeChat.model);
            return <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 600, padding: "3px 10px", borderRadius: 20, background: meta.bg, color: meta.color, border: `1px solid ${meta.color}44` }}>{meta.icon} {meta.label}</span>;
          })()}
          <span style={{ flex: 1 }} />
          <div style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--success)", boxShadow: "0 0 6px var(--success)", animation: "pulse 2s infinite" }} />
          <button onClick={clearChat} style={iconBtnStyle} title="Clear chat">🗑</button>
          <button onClick={() => setConfigOpen(v => !v)} style={iconBtnStyle} title="Agent settings">⚙</button>
        </div>

        {/* Messages */}
        <div style={{ flex: 1, overflowY: "auto", padding: "24px 0", display: "flex", flexDirection: "column" }}>
          {messages.length === 0 && !streamingText ? (
            <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16, padding: 40, textAlign: "center" }}>
              <div style={{ fontSize: 48 }}>✨</div>
              <h2 style={{ fontSize: 22, fontWeight: 700 }}>What can I help you with?</h2>
              <p style={{ color: "var(--muted)", fontSize: 14, maxWidth: 400, lineHeight: 1.6 }}>Ask me anything — I can write code, answer questions, analyze data, and more.</p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center", marginTop: 8 }}>
                {SUGGESTIONS.map((s) => (
                  <button key={s} onClick={() => send(s)} style={{ padding: "8px 14px", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 20, fontSize: 13, cursor: "pointer", color: "var(--text)" }}>{s}</button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg, i) => <MessageRow key={i} msg={msg} index={i} copied={copied} onCopy={copyMsg} />)}
              {streaming && (
                streamingText
                  ? <MessageRow msg={{ role: "assistant", content: streamingText, ts: Date.now(), model }} index={-1} copied={null} onCopy={() => {}} isStreaming />
                  : (
                    <div style={{ display: "flex", gap: 12, padding: "6px 24px" }}>
                      <div style={agentAvatarStyle}>🤖</div>
                      <div style={{ display: "flex", alignItems: "center", gap: 5, padding: "12px 16px", background: "var(--agent-bubble)", border: "1px solid var(--border)", borderRadius: "var(--radius)", borderTopLeftRadius: 4 }}>
                        {[0,200,400].map(d => <div key={d} style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--accent2)", animation: `blink 1.4s ${d}ms infinite` }} />)}
                      </div>
                    </div>
                  )
              )}
            </>
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* ── Input area ── */}
        <div
          style={{ padding: "12px 20px 20px", background: "var(--surface)", borderTop: "1px solid var(--border)", flexShrink: 0 }}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          {/* Attachment previews */}
          {attachments.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
              {attachments.map((att, i) => (
                <div key={i} className="attachment-chip">
                  <span>{att.kind === "image" ? "🖼" : att.kind === "pdf" ? "📄" : "📝"}</span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{att.name}</span>
                  <button onClick={() => setAttachments(prev => prev.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
            </div>
          )}

          {/* Textarea row */}
          <div className={dragOver ? "drag-over" : ""} style={{ display: "flex", alignItems: "flex-end", gap: 8, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: "10px 12px", transition: "border-color .2s, background .2s" }}>
            {/* Paperclip */}
            <button onClick={() => fileInputRef.current?.click()} style={{ ...iconBtnStyle, border: "none", padding: "4px 6px", flexShrink: 0 }} title="Attach file">📎</button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,application/pdf,text/*,.txt,.md,.js,.ts,.py,.json,.csv"
              style={{ display: "none" }}
              onChange={(e) => e.target.files && addFiles(e.target.files)}
            />
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => { setInput(e.target.value); autoResize(e.target); }}
              onKeyDown={handleKey}
              placeholder={dragOver ? "Drop files here…" : "Message AI Agent… (Shift+Enter for newline)"}
              rows={1}
              style={{ flex: 1, background: "transparent", border: "none", outline: "none", color: "var(--text)", fontSize: 14, lineHeight: 1.5, resize: "none", maxHeight: 200, minHeight: 22, fontFamily: "inherit" }}
            />
            <button onClick={() => send()} disabled={streaming || (!input.trim() && attachments.length === 0)} style={{ width: 36, height: 36, background: "var(--accent)", border: "none", borderRadius: 8, color: "#fff", fontSize: 15, cursor: streaming || (!input.trim() && attachments.length === 0) ? "default" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", opacity: streaming || (!input.trim() && attachments.length === 0) ? 0.35 : 1, flexShrink: 0 }}>➤</button>
          </div>

          {/* Footer: hints + token counter */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 6, fontSize: 11, color: "var(--muted)" }}>
            <span>Enter to send · Shift+Enter for newline · Drop files to attach</span>
            <div style={{ display: "flex", alignItems: "center", gap: 10, fontVariantNumeric: "tabular-nums" }}>
              {messages.length > 0 && (
                <span style={{ display: "flex", gap: 6 }}>
                  <span title="Estimated input tokens">↑ ~{liveInTok.toLocaleString()}</span>
                  <span title="Estimated output tokens">↓ ~{outTok.toLocaleString()}</span>
                  <span style={{ color: "var(--accent2)", fontWeight: 600 }} title="Estimated session cost">{formatCost(cost)}</span>
                </span>
              )}
              <span>{input.length}</span>
            </div>
          </div>
        </div>
      </main>

      {/* ── Config Panel ── */}
      {configOpen && (
        <aside style={{ width: 280, background: "var(--surface)", borderLeft: "1px solid var(--border)", display: "flex", flexDirection: "column", overflowY: "auto", flexShrink: 0 }}>
          <div style={{ padding: 16, borderBottom: "1px solid var(--border)", fontWeight: 600, fontSize: 14, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            Agent Settings
            <button onClick={() => setConfigOpen(false)} style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer", fontSize: 16 }}>✕</button>
          </div>
          <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "var(--muted)", marginBottom: 6, textTransform: "uppercase", letterSpacing: ".6px" }}>System Prompt</label>
              <textarea value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} style={{ width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text)", fontSize: 12, padding: "8px 10px", resize: "vertical", outline: "none", fontFamily: "inherit", minHeight: 80 }} />
            </div>
            <div>
              <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "var(--muted)", marginBottom: 6, textTransform: "uppercase", letterSpacing: ".6px" }}>Max Tokens: {maxTokens}</label>
              <input type="range" min={256} max={8192} step={256} value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value))} style={{ width: "100%", accentColor: "var(--accent)" }} />
            </div>
            {messages.length > 0 && (
              <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "10px 12px", fontSize: 12 }}>
                <div style={{ fontWeight: 600, color: "var(--muted)", marginBottom: 6, textTransform: "uppercase", letterSpacing: ".6px", fontSize: 11 }}>Session Usage</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "var(--muted)" }}>Input tokens</span><span>~{inTok.toLocaleString()}</span></div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "var(--muted)" }}>Output tokens</span><span>~{outTok.toLocaleString()}</span></div>
                  <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid var(--border)", paddingTop: 4, marginTop: 2 }}><span style={{ color: "var(--muted)" }}>Est. cost</span><span style={{ color: "var(--accent2)", fontWeight: 600 }}>{formatCost(cost)}</span></div>
                </div>
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}

function MessageRow({ msg, index, copied, onCopy, isStreaming }: {
  msg: Message; index: number; copied: number | null;
  onCopy: (content: string, idx: number) => void; isStreaming?: boolean;
}) {
  const isUser = msg.role === "user";
  const meta = !isUser && msg.model ? modelMeta(msg.model) : null;

  return (
    <div style={{ display: "flex", gap: 12, padding: "6px 24px", flexDirection: isUser ? "row-reverse" : "row" }}>
      <div style={isUser ? userAvatarStyle : agentAvatarStyle}>{isUser ? "👤" : "🤖"}</div>
      <div style={{ maxWidth: "70%", display: "flex", flexDirection: "column", gap: 4, alignItems: isUser ? "flex-end" : "flex-start" }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: "var(--muted)", padding: "0 4px", display: "flex", alignItems: "center", gap: 6 }}>
          {isUser ? "You" : meta ? <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: meta.color }}>{meta.icon} {meta.label}</span> : "Agent"}
          · {formatTime(msg.ts)}
        </div>
        {/* Attachment previews in message */}
        {msg.attachments && msg.attachments.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 4 }}>
            {msg.attachments.map((att, i) => (
              att.kind === "image"
                ? <img key={i} src={`data:${att.mimeType};base64,${att.data}`} alt={att.name} style={{ maxWidth: 220, maxHeight: 180, borderRadius: 8, border: "1px solid var(--border)" }} />
                : <div key={i} className="attachment-chip"><span>{att.kind === "pdf" ? "📄" : "📝"}</span><span>{att.name}</span></div>
            ))}
          </div>
        )}
        <div
          style={{ padding: "12px 16px", borderRadius: "var(--radius)", fontSize: 14, lineHeight: 1.65, wordBreak: "break-word", background: isUser ? "var(--user-bubble)" : "var(--agent-bubble)", border: isUser ? "1px solid rgba(124,109,240,.35)" : "1px solid var(--border)", borderTopLeftRadius: isUser ? undefined : 4, borderTopRightRadius: isUser ? 4 : undefined }}
          dangerouslySetInnerHTML={{ __html: formatContent(msg.content) }}
        />
        {!isStreaming && msg.content && (
          <button onClick={() => onCopy(msg.content, index)} style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 6, color: "var(--muted)", padding: "3px 7px", fontSize: 11, cursor: "pointer" }}>
            {copied === index ? "Copied!" : "Copy"}
          </button>
        )}
      </div>
    </div>
  );
}

const iconBtnStyle: React.CSSProperties = { background: "transparent", border: "1px solid var(--border)", borderRadius: 8, color: "var(--muted)", padding: "6px 8px", cursor: "pointer", fontSize: 14 };
const agentAvatarStyle: React.CSSProperties = { width: 34, height: 34, borderRadius: "50%", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, fontWeight: 700, marginTop: 2, background: "linear-gradient(135deg,var(--accent),var(--accent2))" };
const userAvatarStyle: React.CSSProperties = { width: 34, height: 34, borderRadius: "50%", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, marginTop: 2, background: "var(--user-bubble)", border: "1px solid var(--accent)" };
