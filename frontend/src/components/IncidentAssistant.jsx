import { useState } from 'react';
import { api } from '../api/client.js';
import { Form } from './Form.jsx';

const actions = {
  analyze_logs: 'Analyze error logs',
  summarize_discussion: 'Summarize discussion',
  resolution_report: 'Draft a resolution report',
  prevention: 'Suggest preventive actions',
};

export function IncidentAssistant({ path, available }) {
  const [result, setResult] = useState(null);
  return <section className="panel" aria-label="AI incident assistant">
    <h2>AI incident assistant</h2>
    {!available ? <p className="muted">Configure Gemini on the server to enable incident analysis.</p> : <>
      <p className="muted">Generating sends excerpts from this incident’s description, logs, and recent discussion to Gemini. Review the incident for sensitive information before sending.</p>
      <Form label="Generate suggestion" action={async fields => {
        setResult(null);
        const { data } = await api.post(path + '/assistant', fields, { timeout: 35000 });
        setResult(data.data);
      }}>
        <label>Task<select name="action">{Object.entries(actions).map(([value, label]) =>
          <option key={value} value={value}>{label}</option>)}</select></label>
      </Form>
      {result && <div className="assistant-result" aria-live="polite">
        <h3>{actions[result.action]}</h3>
        <p className="muted">AI suggestion. Verify findings before acting.</p>
        <p className="incident-copy">{result.text}</p>
      </div>}
    </>}
  </section>;
}
