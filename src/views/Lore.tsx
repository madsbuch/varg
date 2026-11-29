/**
 * The Lore's own pages beyond the exercise and music libraries: the
 * training thesis (.spec/thesis.json) and the document library
 * (.spec/library.json). Each is a real screen on the Lore's stack, so Back
 * pops one, like the music library's.
 */
import { formatDateWith } from "../lib/dates";
import { useEffect, useRef, useState } from "react";
import { useApp } from "../lib/app-context";
import type { LibraryDocument } from "../types";
import type { LoreRoute } from "../lib/nav";
import { PageHead } from "./Music";
import { Markdown } from "../components/Markdown";
import { ConfirmSheet, Field, Sheet } from "../components/ui";
import { IconPlus } from "../components/icons";
import { currentThesis, THESIS_LENGTH, thesisVersions, withThesis } from "../lib/thesis";
import { addDocument, DOC_ACCEPT, documentFile, libraryOrder, removeDocument, retryDocument } from "../lib/documents";
import { uid } from "../lib/store";
import { errorText } from "../lib/http";
import { openSettings } from "../lib/nav";

const longDate = (iso: string) => formatDateWith(new Date(`${iso.slice(0, 10)}T12:00:00`), "en-GB", { day: "numeric", month: "short", year: "numeric" });
const by = (who: "mimir" | "you") => (who === "you" ? "You" : "Mímir");

/* --------------------------------- Thesis ---------------------------------- */

/** The thesis followed now: read it, edit it by hand, or go back through its versions. */
// Spec: THS-4, THS-5
export function ThesisScreen({ push, pop }: { push: (r: LoreRoute) => void; pop: () => void }) {
  const { data, update } = useApp();
  const now = currentThesis(data);
  const versions = thesisVersions(data);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(now?.title ?? "");
  const [body, setBody] = useState(now?.body ?? "");
  const [problem, setProblem] = useState<string | null>(null);

  const startEdit = () => {
    setTitle(now?.title ?? "");
    setBody(now?.body ?? "");
    setProblem(null);
    setEditing(true);
  };
  const save = () => {
    const made = withThesis(data, { title, body, reason: "Edited by hand" }, "you", uid("thesis"), new Date().toISOString());
    if ("problem" in made) { setProblem(made.problem); return; }
    const v = made.version;
    if (!made.unchanged) update((d) => ({ ...d, thesis: [...d.thesis.filter((t) => t.id !== v.id), v] }));
    setEditing(false);
  };

  return (
    <div className="screen">
      <PageHead eyebrow="Saga · Lore" title="Training thesis" onBack={pop} />
      {editing ? (
        <div className="card">
          <Field label="Title">
            <input value={title} maxLength={80} onChange={(e) => { setTitle(e.target.value); }} />
          </Field>
          <Field label={`Thesis · ${body.length}/${THESIS_LENGTH}`}>
            <textarea className="thesis-edit" value={body} onChange={(e) => { setBody(e.target.value); }} />
          </Field>
          {problem && <div style={{ color: "var(--danger)", fontSize: 13, marginBottom: 8 }}>{problem}</div>}
          <div className="btn-row">
            <button className="btn primary" onClick={save}>Save</button>
            <button className="btn ghost" onClick={() => { setEditing(false); }}>Cancel</button>
          </div>
        </div>
      ) : now ? (
        <>
          <div className="card thesis">
            <div className="thesis-meta">v{versions.length} · {by(now.editedBy)} · {longDate(now.writtenAt)}</div>
            <h3 className="thesis-title">{now.title}</h3>
            <Markdown text={now.body} />
          </div>
          <button className="btn" style={{ marginTop: 12 }} onClick={startEdit}>Edit</button>
        </>
      ) : (
        <div className="empty">
          <div style={{ fontWeight: 700, color: "var(--text)" }}>No thesis yet</div>
          <div style={{ marginTop: 4 }}>Mímir writes it with you</div>
          <button className="btn sm" style={{ width: "auto", marginTop: 12 }} onClick={startEdit}>Write it myself</button>
        </div>
      )}

      {versions.length > 1 && !editing && (
        <>
          <div className="section-label">Versions · {versions.length}</div>
          <div className="card-grid">
            {[...versions].reverse().map((v) => (
              <button key={v.id} className="list-item" onClick={() => { push({ page: "thesis-version", id: v.id }); }}>
                <div style={{ minWidth: 0 }}>
                  <div className="title">v{v.n} · {v.title}</div>
                  <div className="sub">{by(v.editedBy)} · {longDate(v.writtenAt)}{v.reason !== undefined ? ` · ${v.reason}` : ""}</div>
                </div>
                <span className="chip">›</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** One version, as it was written. */
export function ThesisVersionScreen({ id, pop }: { id: string; pop: () => void }) {
  const { data } = useApp();
  const versions = thesisVersions(data);
  const v = versions.find((x) => x.id === id);
  const current = versions[versions.length - 1]?.id === id;
  return (
    <div className="screen">
      <PageHead eyebrow={`Thesis · v${v?.n ?? "?"}${current ? " · followed now" : ""}`} title={v?.title ?? "Version gone"} onBack={pop} />
      {v && (
        <div className="card thesis">
          <div className="thesis-meta">{by(v.editedBy)} · {longDate(v.writtenAt)}{v.reason !== undefined ? ` · ${v.reason}` : ""}</div>
          <Markdown text={v.body} />
        </div>
      )}
    </div>
  );
}

/* -------------------------------- Documents -------------------------------- */

function DocStatus({ doc }: { doc: LibraryDocument }) {
  if (doc.status === "pending") return <span className="muted">Reading…</span>;
  if (doc.status === "error") return <span style={{ color: "var(--danger)" }}>Not read · {doc.error ?? ""}</span>;
  const out = doc.values.filter((v) => v.flag === "low" || v.flag === "high").length;
  return <span className="muted">{doc.values.length} values{out > 0 ? <> · <span className="doc-out">{out} out of range</span></> : ""}</span>;
}

/** The library: add a photo or a PDF, see what was read off each. */
// Spec: DOC-1, DOC-7
export function DocumentsScreen({ push, pop }: { push: (r: LoreRoute) => void; pop: () => void }) {
  const { data, update } = useApp();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const docs = libraryOrder(data.documents);

  const add = () => {
    if (!file) return;
    setAdding(true);
    setProblem(null);
    addDocument(file, note, uid("doc"), new Date().toISOString(), update)
      .then(() => { setFile(null); setNote(""); })
      .catch((e: unknown) => { setProblem(errorText(e)); })
      .finally(() => { setAdding(false); });
  };

  return (
    <div className="screen">
      <PageHead eyebrow="Saga · Lore" title="Documents" onBack={pop} />
      <input
        ref={input}
        type="file"
        accept={DOC_ACCEPT}
        style={{ display: "none" }}
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { setFile(f); setProblem(null); } }}
      />
      <button className="btn primary" onClick={() => { input.current?.click(); }}>
        <IconPlus width={18} height={18} /> Add a photo or PDF
      </button>

      {docs.length === 0 ? (
        <div className="empty">
          <div style={{ fontWeight: 700, color: "var(--text)" }}>No documents yet</div>
          <div style={{ marginTop: 4 }}>Blood tests, scans, letters</div>
        </div>
      ) : (
        <div className="card-grid" style={{ marginTop: 14 }}>
          {docs.map((d) => (
            <button key={d.id} className="list-item" onClick={() => { push({ page: "document", id: d.id }); }}>
              <div style={{ minWidth: 0 }}>
                <div className="title">{d.title}</div>
                <div className="sub">{longDate(d.documentDate ?? d.createdAt)} · {d.kind} · <DocStatus doc={d} /></div>
              </div>
              <span className="chip">›</span>
            </button>
          ))}
        </div>
      )}

      {file && (
        <Sheet title="Add to the library" onClose={() => { if (!adding) setFile(null); }}>
          <div className="muted" style={{ marginBottom: 10 }}>{file.name} · {(file.size / 1048576).toFixed(1)} MB</div>
          <Field label="Note (optional)">
            <input value={note} placeholder="e.g. Annual blood panel" onChange={(e) => { setNote(e.target.value); }} />
          </Field>
          {problem && <div style={{ color: "var(--danger)", fontSize: 13, marginBottom: 8 }}>{problem}</div>}
          <button className="btn primary" disabled={adding} onClick={add}>{adding ? "Adding…" : "Add"}</button>
        </Sheet>
      )}
    </div>
  );
}

/** One document: what was read off it, its file, Retry and Delete. */
// Spec: DOC-7
export function DocumentScreen({ id, pop }: { id: string; pop: () => void }) {
  const { data, update } = useApp();
  const doc = data.documents.find((d) => d.id === id);
  const [url, setUrl] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const image = doc?.mediaType.startsWith("image/") === true;

  useEffect(() => {
    if (!image) return;
    let made: string | null = null;
    documentFile(id)
      .then((b) => {
        if (!b) { setFileProblem("File missing"); return; }
        made = URL.createObjectURL(b);
        setUrl(made);
      })
      .catch((e: unknown) => { setFileProblem(errorText(e)); });
    return () => { if (made) URL.revokeObjectURL(made); };
  }, [id, image]);

  if (!doc) {
    return (
      <div className="screen">
        <PageHead eyebrow="Documents" title="Document gone" onBack={pop} />
      </div>
    );
  }
  return (
    <div className="screen">
      <PageHead eyebrow={`Documents · ${doc.kind}`} title={doc.title} onBack={pop} />
      <div className="card">
        <div className="thesis-meta">
          {longDate(doc.documentDate ?? doc.createdAt)} · {doc.filename}{doc.model !== undefined ? ` · read by ${doc.model}` : ""}
        </div>
        <div style={{ fontSize: 13 }}><DocStatus doc={doc} /></div>
        {doc.status === "error" && (
          <div className="btn-row" style={{ marginTop: 10 }}>
            <button className="btn sm" onClick={() => { retryDocument(doc, update); }}>Retry</button>
            <button className="btn sm ghost" onClick={() => { openSettings("mimir"); }}>Reading model</button>
          </div>
        )}
        {doc.note !== undefined && <div className="muted" style={{ marginTop: 8 }}>{doc.note}</div>}
        {doc.summary !== undefined && <p style={{ margin: "10px 0 0" }}>{doc.summary}</p>}
      </div>

      {doc.values.length > 0 && (
        <>
          <div className="section-label">Values · {doc.values.length}</div>
          <div className="card doc-values">
            {doc.values.map((v, i) => {
              const out = v.flag === "low" || v.flag === "high";
              return (
                <div key={`${v.name}-${i}`} className="doc-value">
                  <div className="doc-value-name">{v.name}{v.reference !== "" && <span className="doc-value-ref"> · ref {v.reference}</span>}</div>
                  <div className={`doc-value-v ${out ? "doc-out" : ""}`}>
                    {v.value}{v.unit !== "" ? ` ${v.unit}` : ""}{out ? ` · ${v.flag}` : ""}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {image && (
        <>
          <div className="section-label">Original</div>
          {url ? <img className="doc-image" src={url} alt={doc.title} /> : fileProblem ? <div style={{ color: "var(--danger)" }}>{fileProblem}</div> : null}
        </>
      )}

      <button className="link danger-link" style={{ marginTop: 18 }} onClick={() => { setDeleting(true); }}>Delete document</button>
      {deleting && (
        <ConfirmSheet
          title={`Delete ${doc.title}?`}
          message="Its file and what was read off it go."
          confirmLabel="Delete"
          onConfirm={() => { void removeDocument(doc.id, update); pop(); }}
          onClose={() => { setDeleting(false); }}
        />
      )}
    </div>
  );
}
