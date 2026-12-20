import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactUrl } from '../src/app.js';

test('request log hides the admin token in URLs', () => {
  assert.equal(redactUrl('/api/events?token=abc123'), '/api/events?token=[hidden]');
  assert.equal(redactUrl('/api/x?a=1&token=abc&b=2'), '/api/x?a=1&token=[hidden]&b=2');
  assert.equal(redactUrl('/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=abc&hub.challenge=1'), '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=[hidden]&hub.challenge=1');
  assert.equal(redactUrl('/api/webhooks/whatsapp?hub.verify_token=abc&hub_mode=subscribe&hub_verify_token=abc'), '/api/webhooks/whatsapp?hub.verify_token=[hidden]&hub_mode=subscribe&hub_verify_token=[hidden]');
  assert.equal(redactUrl('/api/stats'), '/api/stats');
  assert.equal(redactUrl(), '');
});
