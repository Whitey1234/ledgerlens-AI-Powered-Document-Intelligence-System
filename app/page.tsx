"use client";

import { ChangeEvent, DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

type DocumentRow = {
  document_id: string;
  original_filename: string;
  file_type: string;
  processing_status: string;
  created_at?: string;
  invoice_number?: string | null;
  supplier_name?: string | null;
  requires_manual_review?: boolean;
  extracted_text?: { text?: string; pages?: { text?: string }[] };
};
type Invoice = {
  invoice_number?: string | null; invoice_date?: string | null; supplier_name?: string | null;
  customer_name?: string | null; subtotal?: number | null; tax?: number | null; shipping?: number | null;
  total?: number | null; currency?: string | null;
  line_items?: { description?: string | null; quantity?: number | null; unit_price?: number | null; line_total?: number | null }[];
  validation?: { is_valid: boolean; requires_manual_review: boolean; errors: { field: string; message: string }[]; warnings: { field: string; message: string }[] };
};
type ChatMessage = { role: "user" | "assistant"; content: string; sources?: { document_id: string; filename: string }[] };
const API = process.env.NEXT_PUBLIC_API_URL || "";
const supported = ".pdf,.jpg,.jpeg,.png,.tif,.tiff,.xlsx,.xls,.csv";
const money = (value?: number | null, currency?: string | null) => value == null ? "—" : `${currency || ""} ${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim();

export default function Home() {
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<DocumentRow | null>(null);
  const [detail, setDetail] = useState<{ document: DocumentRow; invoice: Invoice | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [dragging, setDragging] = useState(false);
  const [leftId, setLeftId] = useState("");
  const [rightId, setRightId] = useState("");
  const [comparison, setComparison] = useState<Record<string, unknown> | null>(null);
  const [corrections, setCorrections] = useState<Record<string, string>>({});
  const [chatDocumentIds, setChatDocumentIds] = useState<string[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const loadDocuments = useCallback(async () => {
    try {
      const response = await fetch(`${API}/api/documents?limit=100`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Could not load documents");
      setDocuments(data.documents || []);
      setMessage("");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Backend is unavailable"); }
  }, []);

  useEffect(() => { const initial = window.setTimeout(loadDocuments, 0); const timer = window.setInterval(loadDocuments, 7000); return () => { window.clearTimeout(initial); window.clearInterval(timer); }; }, [loadDocuments]);

  const upload = async (files: FileList | File[]) => {
    if (!files.length) return;
    setBusy(true); setMessage(`Uploading ${files.length} document${files.length === 1 ? "" : "s"}…`);
    const form = new FormData();
    Array.from(files).forEach((file) => form.append("files", file));
    try {
      const response = await fetch(`${API}/api/documents/upload-multiple`, { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Upload failed");
      const failed = (data.results || []).filter((item: { success: boolean }) => !item.success).length;
      setMessage(`${data.count - failed} uploaded${failed ? ` · ${failed} failed` : ""}. Processing will continue in the background.`);
      await loadDocuments();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Upload failed"); }
    finally { setBusy(false); if (picker.current) picker.current.value = ""; }
  };

  const openDetail = async (row: DocumentRow) => {
    setSelected(row); setDetail(null); setMessage("");
    try {
      const response = await fetch(`${API}/api/documents/${row.document_id}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Could not load document");
      setDetail(data);
      const invoice = data.invoice || {};
      setCorrections(Object.fromEntries(["invoice_number", "invoice_date", "supplier_name", "customer_name", "subtotal", "tax", "shipping", "total", "currency"].map((key) => [key, invoice[key] ?? ""])));
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not load document"); }
  };

  const saveCorrections = async () => {
    if (!selected) return;
    const payload: Record<string, unknown> = {};
    for (const key of ["invoice_number", "invoice_date", "supplier_name", "customer_name", "currency"]) payload[key] = corrections[key] || null;
    for (const key of ["subtotal", "tax", "shipping", "total"]) payload[key] = corrections[key] === "" ? null : Number(corrections[key]);
    try {
      const response = await fetch(`${API}/api/documents/${selected.document_id}/correction`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await response.json(); if (!response.ok) throw new Error(data.detail || "Correction failed");
      setDetail((current) => current ? { ...current, invoice: data.invoice } : current); setMessage("Correction saved and revalidated."); await loadDocuments();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Correction failed"); }
  };

  const search = async () => {
    if (!query.trim()) { await loadDocuments(); return; }
    try {
      const response = await fetch(`${API}/api/documents/search?q=${encodeURIComponent(query)}`);
      const data = await response.json(); if (!response.ok) throw new Error(data.detail || "Search failed");
      const ids = new Set((data.results || []).map((row: { document_id: string }) => row.document_id));
      setDocuments((current) => current.filter((doc) => ids.has(doc.document_id)));
      setMessage(`${data.count} matching invoice${data.count === 1 ? "" : "s"}`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Search failed"); }
  };

  const compare = async () => {
    if (!leftId || !rightId) return;
    try {
      const response = await fetch(`${API}/api/documents/compare?document_a=${encodeURIComponent(leftId)}&document_b=${encodeURIComponent(rightId)}`);
      const data = await response.json(); if (!response.ok) throw new Error(data.detail || "Comparison failed"); setComparison(data.report);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Comparison failed"); }
  };

  const askChat = async () => {
    const question = chatInput.trim();
    if (!question || !chatDocumentIds.length || chatBusy) return;
    setChatBusy(true); setChatInput(""); setChatMessages((current) => [...current, { role: "user", content: question }]);
    try {
      const history = chatMessages.map(({ role, content }) => ({ role, content }));
      const response = await fetch(`${API}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, document_ids: chatDocumentIds, history }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Chat request failed");
      setChatMessages((current) => [...current, { role: "assistant", content: data.answer, sources: data.sources || [] }]);
    } catch (error) {
      setChatMessages((current) => [...current, { role: "assistant", content: error instanceof Error ? error.message : "Chat request failed" }]);
    } finally { setChatBusy(false); }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => { event.preventDefault(); setDragging(false); void upload(event.dataTransfer.files); };
  const counts = useMemo(() => ({ total: documents.length, completed: documents.filter((d) => d.processing_status === "completed").length, failed: documents.filter((d) => d.processing_status === "failed").length, review: documents.filter((d) => d.requires_manual_review).length }), [documents]);
  const detailInvoice = detail?.invoice;

  return <main className="shell">
    <aside className="sidebar">
      <a href="#overview" className="brand"><span className="brand-mark">◈</span><span>Ledger<span className="brand-light">Lens</span><small>DOCUMENT INTELLIGENCE</small></span></a>
      <div className="nav-label">WORKSPACE</div>
      <a className="nav-item active" href="#overview"><span>▦</span> Overview</a>
      <a className="nav-item" href="#documents"><span>▤</span> Documents <b>{documents.length}</b></a>
      <a className="nav-item" href="#upload"><span>⇧</span> Upload files</a>
      <a className="nav-item" href="#compare"><span>⇄</span> Compare</a>
      <a className="nav-item" href="#assistant"><span>✳</span> AI assistant</a>
      <div className="sidebar-foot"><div className="connection-dot"/> API connection <span>•</span><a href={`${API}/health`} target="_blank" rel="noreferrer">check</a><p>AI DOCUMENT INTELLIGENCE<br/>Workspace · Local</p></div>
    </aside>
    <section className="main-area">
      <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <strong>Overview</strong></div><div className="top-actions"><span className="live-dot"/> Live updates <span className="avatar">A</span></div></header>
      <div className="content" id="overview">
        <div className="welcome-row"><div><div className="eyebrow">DOCUMENT OPERATIONS</div><h1>Good morning<span className="blue">.</span></h1><p className="subhead">An overview of your document processing workspace.</p></div><a href="#upload" className="primary-button"><span>＋</span> Upload documents</a></div>
        {message && <div className={`notice ${message.toLowerCase().includes("failed") || message.toLowerCase().includes("unavailable") ? "notice-error" : ""}`} role="status">{message}</div>}
        <div className="stats-grid">
          <Stat label="Total documents" value={counts.total} note="Across your workspace" icon="▤" tone="blue-tone"/>
          <Stat label="Completed" value={counts.completed} note="Successfully processed" icon="✓" tone="green-tone"/>
          <Stat label="Needs review" value={counts.review} note="Requires your attention" icon="◉" tone="amber-tone"/>
          <Stat label="Failed" value={counts.failed} note="Could not be processed" icon="!" tone="red-tone"/>
        </div>
        <section className="panel upload-panel" id="upload">
          <div className="section-heading"><div><div className="eyebrow">GET STARTED</div><h2>Upload documents</h2><p>Add one or more files to extract and validate invoice data.</p></div><span className="format-pill">PDF · Images · Spreadsheets</span></div>
          <div className={`dropzone ${dragging ? "dragging" : ""}`} onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={handleDrop}>
            <input ref={picker} type="file" accept={supported} multiple hidden onChange={(e: ChangeEvent<HTMLInputElement>) => e.target.files && void upload(e.target.files)}/>
            <div className="upload-icon">⇧</div><strong>{busy ? "Uploading your files…" : "Drop your files here"}</strong><span>or <button className="text-button" onClick={() => picker.current?.click()}>browse files</button> from your computer</span>
            <small>PDF, JPG, PNG, TIFF, XLSX, XLS, CSV <i>·</i> Up to 25 MB per file</small>
          </div>
        </section>
        <section className="panel documents-panel" id="documents">
          <div className="section-heading list-heading"><div><div className="eyebrow">YOUR WORKSPACE</div><h2>Recent documents</h2><p>Track processing progress and review extracted invoice data.</p></div><div className="search-box"><span>⌕</span><input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void search()} placeholder="Search invoices…"/><button onClick={() => void search()}>Search</button></div></div>
          <div className="table-wrap"><table><thead><tr><th>DOCUMENT</th><th>INVOICE</th><th>SUPPLIER</th><th>UPLOADED</th><th>STATUS</th><th/></tr></thead><tbody>
            {documents.map((doc) => <tr key={doc.document_id} onClick={() => void openDetail(doc)} className="clickable-row"><td><div className="file-cell"><span className={`file-badge ${doc.file_type === "pdf" ? "pdf" : "sheet"}`}>{doc.file_type.toUpperCase().slice(0, 3)}</span><span><strong>{doc.original_filename}</strong><small>{doc.file_type.toUpperCase()} document</small></span></div></td><td>{doc.invoice_number || <span className="muted">—</span>}</td><td>{doc.supplier_name || <span className="muted">—</span>}</td><td>{doc.created_at ? new Date(doc.created_at).toLocaleDateString() : "—"}</td><td><Status status={doc.processing_status} review={doc.requires_manual_review}/></td><td className="row-arrow">›</td></tr>)}
            {!documents.length && <tr><td colSpan={6} className="empty-state"><span>▤</span><strong>No documents yet</strong><small>Upload your first invoice to see it here.</small></td></tr>}
          </tbody></table></div><div className="table-footer">Showing <strong>{documents.length}</strong> documents <button onClick={() => void loadDocuments()}>↻ Refresh</button></div>
        </section>
        <section className="panel assistant-panel" id="assistant">
          <div className="section-heading"><div><div className="eyebrow">DOCUMENT Q&amp;A</div><h2>Ask your documents</h2><p>Ask about extracted invoice details. Answers are grounded in the documents you select.</p></div><span className="assistant-mark">✳</span></div>
          <div className="assistant-layout">
            <div className="assistant-sources"><strong>Select source documents <small>{chatDocumentIds.length}/5</small></strong><div className="source-options">{documents.filter((doc) => doc.processing_status === "completed").map((doc) => <label key={doc.document_id} className="source-option"><input type="checkbox" checked={chatDocumentIds.includes(doc.document_id)} disabled={!chatDocumentIds.includes(doc.document_id) && chatDocumentIds.length >= 5} onChange={(event) => setChatDocumentIds((current) => event.target.checked ? [...current, doc.document_id] : current.filter((id) => id !== doc.document_id))}/><span><b>{doc.original_filename}</b><small>{doc.invoice_number || "Processed document"}{doc.supplier_name ? ` · ${doc.supplier_name}` : ""}</small></span></label>)}{!documents.some((doc) => doc.processing_status === "completed") && <small className="no-sources">Completed documents will appear here.</small>}</div></div>
            <div className="assistant-chat"><div className="chat-transcript" aria-live="polite">{!chatMessages.length && <div className="chat-empty"><span>✳</span><strong>Ask a question about your invoices</strong><small>For example: “What is the total on this invoice?”</small></div>}{chatMessages.map((message, index) => <div className={`chat-message ${message.role}`} key={index}><span className="chat-role">{message.role === "user" ? "YOU" : "LEDGERLENS AI"}</span><p>{message.content}</p>{message.sources?.length ? <div className="chat-citations">Sources: {message.sources.map((source) => <button key={source.document_id} onClick={() => { const doc = documents.find((row) => row.document_id === source.document_id); if (doc) void openDetail(doc); }}>{source.filename}</button>)}</div> : null}</div>)}{chatBusy && <div className="chat-thinking"><i/> Reviewing selected documents…</div>}</div>
              <div className="chat-composer"><textarea value={chatInput} onChange={(event) => setChatInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void askChat(); } }} placeholder={chatDocumentIds.length ? "Ask a question about your selected documents…" : "Select at least one processed document first"} disabled={!chatDocumentIds.length || chatBusy} maxLength={1200}/><button className="primary-button" onClick={() => void askChat()} disabled={!chatDocumentIds.length || !chatInput.trim() || chatBusy}>{chatBusy ? "Thinking…" : "Ask AI →"}</button></div><small className="chat-disclaimer">AI responses can be inaccurate. Verify important figures against the source document.</small>
            </div>
          </div>
        </section>
        <section className="panel compare-panel" id="compare"><div className="section-heading"><div><div className="eyebrow">RECONCILIATION</div><h2>Compare documents</h2><p>Review extracted invoice fields side by side.</p></div><span className="compare-symbol">⇄</span></div>
          <div className="compare-controls"><label>DOCUMENT A<select value={leftId} onChange={(e) => setLeftId(e.target.value)}><option value="">Select a document</option>{documents.map((d) => <option key={d.document_id} value={d.document_id}>{d.original_filename}</option>)}</select></label><span className="versus">VS</span><label>DOCUMENT B<select value={rightId} onChange={(e) => setRightId(e.target.value)}><option value="">Select a document</option>{documents.map((d) => <option key={d.document_id} value={d.document_id}>{d.original_filename}</option>)}</select></label><button className="secondary-button" disabled={!leftId || !rightId} onClick={() => void compare()}>Compare fields <span>→</span></button></div>
          {comparison && <div className="comparison-result"><Comparison report={comparison}/></div>}
        </section>
        <footer>LedgerLens <span>·</span> AI-powered document intelligence <span>·</span> Connected to FastAPI</footer>
      </div>
    </section>
    {selected && <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && setSelected(null)}><section className="detail-modal"><header><div><div className="eyebrow">DOCUMENT DETAILS</div><h2>{selected.original_filename}</h2></div><button className="close-button" onClick={() => setSelected(null)}>×</button></header>{!detail ? <p className="modal-loading">Loading document details…</p> : <><div className="detail-status"><Status status={detail.document.processing_status} review={detail.document.requires_manual_review}/><span>{detail.document.created_at ? new Date(detail.document.created_at).toLocaleString() : ""}</span><button className="text-button" onClick={async () => { const response = await fetch(`${API}/api/documents/${selected.document_id}/reprocess`, { method: "POST" }); const data = await response.json(); setMessage(data.processing_status === "queued" ? "Document queued for reprocessing." : data.detail || "Reprocessing failed"); await loadDocuments(); }}>↻ Reprocess</button></div>
      {detailInvoice ? <><h3>Extracted invoice information</h3><div className="invoice-grid">{(["invoice_number", "invoice_date", "supplier_name", "customer_name", "subtotal", "tax", "shipping", "total", "currency"] as const).map((key) => <label key={key}><span>{key.replaceAll("_", " ").toUpperCase()}</span><input value={corrections[key] || ""} onChange={(e) => setCorrections((prev) => ({ ...prev, [key]: e.target.value }))}/></label>)}</div><button className="primary-button save-button" onClick={() => void saveCorrections()}>Save corrections</button><h3>Line items</h3><div className="table-wrap"><table><thead><tr><th>DESCRIPTION</th><th>QTY</th><th>UNIT PRICE</th><th>LINE TOTAL</th></tr></thead><tbody>{(detailInvoice.line_items || []).map((line, index) => <tr key={index}><td>{line.description || "—"}</td><td>{line.quantity ?? "—"}</td><td>{money(line.unit_price, detailInvoice.currency)}</td><td>{money(line.line_total, detailInvoice.currency)}</td></tr>)}{!detailInvoice.line_items?.length && <tr><td colSpan={4}>No line items extracted.</td></tr>}</tbody></table></div><h3>Validation</h3><div className="validation-list">{[...(detailInvoice.validation?.errors || []), ...(detailInvoice.validation?.warnings || [])].map((item, i) => <p key={i}><strong>{item.field}</strong> · {item.message}</p>)}{!detailInvoice.validation?.errors.length && !detailInvoice.validation?.warnings.length && <p>Validation passed with no findings.</p>}</div></> : <p>Invoice extraction is pending. This panel refreshes when you reopen the document after processing.</p>}
      {detail.document.extracted_text && <><h3>Extracted text</h3><pre className="extracted-text">{detail.document.extracted_text.text || JSON.stringify(detail.document.extracted_text, null, 2)}</pre></>}
      <h3>Processing history</h3><History documentId={selected.document_id}/></>}</section></div>}
  </main>;
}

function Stat({ label, value, note, icon, tone }: { label: string; value: number; note: string; icon: string; tone: string }) {
  return <article className="stat-card"><div className={`stat-icon ${tone}`}>{icon}</div><span className="stat-label">{label}</span><strong className="stat-value">{value}</strong><small>{note}</small></article>;
}
function Status({ status, review }: { status: string; review?: boolean }) {
  const normalized = status || "unknown";
  return <span className={`status status-${normalized}`}><i/>{normalized === "processing" ? "Processing" : normalized.charAt(0).toUpperCase() + normalized.slice(1)}{review && normalized === "completed" ? " · Review" : ""}</span>;
}
function Comparison({ report }: { report: Record<string, unknown> }) {
  const groups = [["Matching fields", report.matching_fields as { field: string; value: unknown }[]], ["Mismatched fields", report.mismatched_fields as { field: string; document_a: unknown; document_b: unknown; difference?: number }[]], ["Missing fields", report.missing_fields as { field: string; document_a: unknown; document_b: unknown }[]]] as const;
  return <div className="comparison-groups">{groups.map(([title, rows]) => <div key={title}><strong>{title} <span>{rows?.length || 0}</span></strong>{rows?.map((row, index) => <p key={index}><b>{row.field}</b>{"value" in row ? ` · ${String(row.value)}` : ` · A: ${String(row.document_a ?? "missing")} / B: ${String(row.document_b ?? "missing")}`}{"difference" in row && row.difference !== undefined ? ` · Δ ${row.difference}` : ""}</p>)}</div>)}</div>;
}
function History({ documentId }: { documentId: string }) {
  const [rows, setRows] = useState<{ action?: string; status?: string; created_at?: string }[]>([]);
  useEffect(() => { let active = true; fetch(`${API}/api/documents/${documentId}/history`).then((r) => r.json()).then((data) => active && setRows(data.history || [])).catch(() => undefined); return () => { active = false; }; }, [documentId]);
  return <div className="history-list">{rows.map((row, index) => <p key={index}><i/>{row.action || row.status || "Updated"}<small>{row.created_at ? new Date(row.created_at).toLocaleString() : ""}</small></p>)}{!rows.length && <p>No processing history available.</p>}</div>;
}
