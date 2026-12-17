import { useRef, useState } from 'react';
import { api, message } from '../api/client.js';

const maxLength = 18000;
const supported = /\.(?:[cm]?js|jsx|tsx?)$/i;
const locationText = at => `${at.file}:${at.line}${at.column ? ':' + at.column : ''}`;

export function SourceDiagnostics({ path, locations, assistantAvailable, onResolve }) {
  const [file, setFile] = useState(null);
  const [draft, setDraft] = useState('');
  const [diagnosis, setDiagnosis] = useState(null);
  const [proposal, setProposal] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [downloaded, setDownloaded] = useState(false);
  const restoreFocus = useRef(null);

  function edit(value) {
    setDraft(value);
    setDiagnosis(null);
    setProposal(null);
    setError('');
    setStatus('');
    setDownloaded(false);
  }

  async function choose(event) {
    const selected = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!selected) return;
    setBusy('read');
    edit('');
    setFile(null);
    try {
      if (!supported.test(selected.name) || selected.name.length > 180) throw new Error('Choose a .js, .jsx, .mjs, .cjs, .ts, or .tsx file.');
      if (selected.size > maxLength * 4) throw new Error('Choose a file with up to 18,000 characters.');
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(await selected.arrayBuffer());
      const original = raw.replace(/\r\n?/g, '\n');
      if (!original || original.length > maxLength || original.includes('\0')) throw new Error('Choose a nonempty UTF-8 source file with up to 18,000 characters.');
      setFile({ name: selected.name, original, crlf: raw.includes('\r\n') });
      setDraft(original);
    } catch (error) {
      setError(error instanceof TypeError ? 'This file could not be read as UTF-8 text.' : error.message);
    } finally { setBusy(null); }
  }

  async function run(task) {
    setBusy(task);
    setError('');
    setStatus('');
    if (task === 'fix') setProposal(null);
    try {
      const { data } = await api.post(`${path}/source/${task}`,
        { filename: file.name, source: draft }, { timeout: 35000 });
      if (task === 'check') setDiagnosis(data.data);
      else setProposal(data.data);
    } catch (error) {
      setError(message(error));
    } finally { setBusy(null); }
  }

  function apply() {
    const { start, search, replacement } = proposal.patch;
    if (draft.slice(start, start + search.length) !== search) {
      setError('The draft changed. Generate a fresh suggestion.');
      return;
    }
    edit(draft.slice(0, start) + replacement + draft.slice(start + search.length));
    setStatus('Fix applied to the draft. Check the edited source before downloading.');
    restoreFocus.current?.focus();
  }

  function download() {
    const text = file.crlf ? draft.replace(/\n/g, '\r\n') : draft;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'fixed-' + file.name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setDownloaded(true);
    setStatus('Draft downloaded. Test it in your application before resolving the incident.');
  }

  async function resolveIncident() {
    if (!window.confirm('Have you tested the revised file in your application and confirmed that the issue is fixed?')) return;
    setBusy('resolve');
    setError('');
    try {
      await onResolve();
      setStatus('Incident marked as resolved.');
    } catch (error) {
      setError(message(error));
    } finally { setBusy(null); }
  }

  return <section className="panel source-diagnostics" aria-label="Source diagnostics">
    <h2>Source diagnostics</h2>
    {locations.length ? <div className="source-trace">
      <h3>File locations in the saved stack trace</h3>
      <ul>{locations.map(item => <li key={locationText(item)}><code>{locationText(item)}</code></li>)}</ul>
    </div> : <p className="muted">Save a stack trace in Error logs to see its file and line references.</p>}
    <label>Source file <small>JavaScript or TypeScript, up to 18,000 characters</small>
      <input type="file" accept=".js,.jsx,.mjs,.cjs,.ts,.tsx" onChange={choose} disabled={Boolean(busy)} />
    </label>
    {error && <p className="error" role="alert">{error}</p>}
    {status && <p className="success" role="status">{status}</p>}
    {file && <>
      <label className="source-editor-label">Draft · {file.name}
        <textarea ref={restoreFocus} rows={11} value={draft} maxLength={maxLength} className="log-input"
          onChange={event => edit(event.target.value)} spellCheck={false} disabled={Boolean(busy)} />
      </label>
      <div className="incident-actions">
        <button type="button" onClick={() => run('check')} disabled={!draft.length || Boolean(busy)}>
          {busy === 'check' ? 'Checking…' : 'Check source'}
        </button>
        {assistantAvailable && <button type="button" className="secondary" onClick={() => run('fix')} disabled={!draft.length || Boolean(busy)}>
          {busy === 'fix' ? 'Generating fix…' : 'Generate fix with Gemini'}
        </button>}
        {draft !== file.original && <button type="button" className="secondary" onClick={() => edit(file.original)} disabled={Boolean(busy)}>Reset draft</button>}
        <button type="button" className="secondary" onClick={download}
          disabled={draft === file.original || !diagnosis || Boolean(diagnosis.syntaxError) || Boolean(busy)}>Download checked draft</button>
        {downloaded && onResolve && <button type="button" className="secondary" onClick={resolveIncident} disabled={Boolean(busy)}>
          {busy === 'resolve' ? 'Resolving…' : 'Mark resolved after testing'}
        </button>}
      </div>
      {assistantAvailable && <p className="muted">Generating a fix sends the draft and excerpts of the saved logs to Gemini. Review them for sensitive information first.</p>}
      {diagnosis && <div className="source-output" aria-live="polite">
        {diagnosis.syntaxError ? <p className="error"><strong>Syntax error at line {diagnosis.syntaxError.line}, column {diagnosis.syntaxError.column}.</strong> {diagnosis.syntaxError.message}</p> :
          <p className="success">No syntax errors found. Runtime behavior still needs to be tested in your application.</p>}
        {diagnosis.frames.length > 0 && <p>Matching stack locations: {diagnosis.frames.map(locationText).join(', ')}</p>}
        {diagnosis.excerpt.length > 0 && <pre className="incident-log">{diagnosis.excerpt.map(row => `${row.line}  ${row.text}`).join('\n')}</pre>}
      </div>}
      {proposal && <div className="source-output" aria-live="polite">
        <h3>Suggested fix</h3><p className="incident-copy">{proposal.summary}</p>
        {proposal.patch ? <>
          <div className="source-diff"><div><h4>Before</h4><pre className="incident-log">{proposal.patch.search}</pre></div>
            <div><h4>After</h4><pre className="incident-log">{proposal.patch.replacement || '(Remove this snippet)'}</pre></div></div>
          <button type="button" onClick={apply} disabled={Boolean(busy)}>Apply to draft</button>
        </> : <p className="muted">No applicable edit was returned. Edit the draft manually or add more evidence to the incident.</p>}
      </div>}
    </>}
  </section>;
}
