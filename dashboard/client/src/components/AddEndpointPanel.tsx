/**
 * "Add endpoint": either fill in the form for one endpoint, or import a list from a
 * .csv / .txt file (checked and corrected in ImportEndpointsDialog before anything is added).
 */
import { useId, useRef, useState } from "react";
import type { EndpointInput } from "../api/endpoints";
import { MAX_IMPORT_BYTES, kindFromFile, type ImportKind } from "../utils/endpointImport";
import { EndpointForm } from "./EndpointForm";
import { ImportEndpointsDialog } from "./ImportEndpointsDialog";

interface Props {
  submitLabel: string;
  onSubmit: (input: EndpointInput) => Promise<void>;
  onCancel?: () => void;
  existingUrls: string[];
  /** Called once the import window closes, if anything was added. */
  onImported: (added: number) => Promise<void> | void;
  autoFocus?: boolean;
}

const CSV_EXAMPLE = `url,alert email,method,interval,alert after
https://api.example.com/health,oncall@gmail.com,GET,30 seconds,3
https://api.example.com/orders,,,5 minutes,
api.example.com/users`;

const TXT_EXAMPLE = `[
https://api.example.com/health
30 seconds
]
[
https://api.example.com/orders
oncall@gmail.com
POST
5 minutes
alert after 5
]`;

export function AddEndpointPanel({ submitLabel, onSubmit, onCancel, existingUrls, onImported, autoFocus }: Props) {
  const id = useId();
  const [mode, setMode] = useState<"single" | "import">("single");
  const [file, setFile] = useState<{ name: string; kind: ImportKind; text: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // Endpoints added while the import window is open. The board is only refreshed once it
  // closes, so a refresh can't unmount the window while refused records are still being fixed.
  const added = useRef(0);

  function closeImport() {
    setFile(null);
    const n = added.current;
    added.current = 0;
    if (n > 0) void onImported(n);
  }

  async function pick(f: File | undefined) {
    setFileError(null);
    if (!f) return;
    if (f.size > MAX_IMPORT_BYTES) { setFileError("That file is larger than 1 MB. Split it into smaller files."); return; }
    try {
      const text = (await f.text()).replace(/^﻿/, "");   // drop the BOM Excel / Notepad add
      setFile({ name: f.name, kind: kindFromFile(f.name, text), text });
    } catch {
      setFileError("Couldn't read that file. Save it as plain text (.csv or .txt) and try again.");
    } finally {
      if (input.current) input.current.value = "";             // choosing the same file again re-opens it
    }
  }

  return (
    <>
      <div className="add-mode" role="group" aria-label="How to add">
        <button type="button" aria-pressed={mode === "single"} onClick={() => setMode("single")}>Enter one endpoint</button>
        <button type="button" aria-pressed={mode === "import"} onClick={() => setMode("import")}>Import from file (.csv / .txt)</button>
      </div>

      {mode === "single" ? (
        <EndpointForm submitLabel={submitLabel} onSubmit={onSubmit} onCancel={onCancel} autoFocus={autoFocus} />
      ) : (
        <div className="import-pick">
          <p className="muted small">
            Only the URL is required. Anything left out uses the default: <strong>GET</strong>, every <strong>60 seconds</strong>,
            the <strong>default alert email</strong>, alert after <strong>3</strong> failed checks in a row.
            You can fix any problems in the file before anything is added.
          </p>
          <details>
            <summary className="small">CSV format: one endpoint per row</summary>
            <p className="muted small">Column 1 is the URL, column 2 the alert email, then method, check interval and alert after. A heading row is optional. With one, columns can be in any order. Leave a cell empty to use the default.</p>
            <pre>{CSV_EXAMPLE}</pre>
          </details>
          <details>
            <summary className="small">TXT format: each endpoint between [ and ]</summary>
            <p className="muted small">One detail per line, in any order. Lines like <code>interval: 30 seconds</code> also work.</p>
            <pre>{TXT_EXAMPLE}</pre>
          </details>
          <div className="dialog-actions" style={{ justifyContent: "flex-start" }}>
            <input
              ref={input} id={`${id}-file`} type="file" accept=".csv,.txt,text/csv,text/plain" hidden
              onChange={e => void pick(e.target.files?.[0])}
            />
            <button type="button" onClick={() => input.current?.click()}>Choose file…</button>
            {onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancel</button>}
          </div>
          {fileError && <p className="error small" role="alert">{fileError}</p>}
        </div>
      )}

      {file && (
        <ImportEndpointsDialog
          fileName={file.name} kind={file.kind} initialText={file.text} existingUrls={existingUrls}
          onClose={closeImport}
          onImported={n => { added.current += n; }}
        />
      )}
    </>
  );
}
