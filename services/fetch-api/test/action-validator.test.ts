import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ActionValidator } from '../src/services/action-validator.service';
import type { Action } from '../src/types';

test('accepts a valid action list', () => {
  const actions: Action[] = [
    { type: 'navigate', url: 'https://listings.test/search' },
    { type: 'waitForSelector', selector: '.card' },
    { type: 'getContent', saveTo: 'pageHtml' },
  ];

  assert.deepEqual(ActionValidator.validate(actions), { valid: true, errors: [] });
});

test('names the action and the missing field', () => {
  const actions = [{ type: 'click' }, { type: 'teleport' }] as unknown as Action[];

  assert.deepEqual(ActionValidator.validate(actions), {
    valid: false,
    errors: ['Action at index 0: click requires selector', "Action at index 1: unknown action type 'teleport'"],
  });
});

test('rejects an evaluate expression that calls code', () => {
  const result = ActionValidator.validate([{ type: 'evaluate', expression: 'alert(1)' }]);

  assert.equal(result.valid, false);
});
