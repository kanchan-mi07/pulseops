import { useState } from 'react';
import { message } from '../api/client.js';

export function Form({ action, label, children, success, reset = false }) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState(null);
  async function submit(event) {
    event.preventDefault();
    const node = event.currentTarget;
    setPending(true);
    setFeedback(null);
    try {
      await action(Object.fromEntries(new FormData(node)));
      if (reset) node.reset();
      if (success) setFeedback({ text: success, error: false });
    } catch (error) {
      setFeedback({ text: message(error), error: true });
    } finally {
      setPending(false);
    }
  }
  return <form onSubmit={submit}>
    <fieldset disabled={pending}>{children}<button type="submit">{pending ? 'Working…' : label}</button></fieldset>
    {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'error' : 'success'}>{feedback.text}</p>}
  </form>;
}

export function Field({ label, name, type = 'text', ...props }) {
  return <label>{label}<input name={name} type={type} required {...props} /></label>;
}
