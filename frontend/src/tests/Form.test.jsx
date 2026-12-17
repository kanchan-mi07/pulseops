// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Field, Form } from '../components/Form.jsx';

let host;
let root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

test('submits accessible form fields and reports success', async () => {
  const action = vi.fn().mockResolvedValue(undefined);
  await act(async () => root.render(<Form action={action} label="Save profile" success="Profile saved.">
    <Field label="Name" name="name" />
  </Form>));
  expect(host.querySelector('label').textContent).toBe('Name');
  host.querySelector('input').value = 'Casey';
  await act(async () => host.querySelector('button').click());
  expect(action).toHaveBeenCalledWith({ name: 'Casey' });
  expect(host.querySelector('[role="status"]').textContent).toBe('Profile saved.');
});

test('surfaces API errors and allows retry', async () => {
  const action = vi.fn().mockRejectedValue({ response: { data: { error: { message: 'Try again.' } } } });
  await act(async () => root.render(<Form action={action} label="Send invitation" />));
  const button = host.querySelector('button');
  await act(async () => button.click());
  expect(host.querySelector('[role="alert"]').textContent).toBe('Try again.');
  expect(button.disabled).toBe(false);
});
