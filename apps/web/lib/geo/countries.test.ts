import assert from 'node:assert/strict';
import test from 'node:test';

import { listCountries } from './countries.ts';

test('lists real countries by name, including Nigeria and the UK', () => {
  const list = listCountries();
  assert.equal(list.find((c) => c.code === 'NG')?.name, 'Nigeria');
  assert.ok(list.find((c) => c.code === 'GB'));
  assert.ok(list.length > 200);
  assert.ok(!list.some((c) => c.code === 'ZZ'));
});
