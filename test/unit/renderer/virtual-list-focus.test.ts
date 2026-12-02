// XAIBO-PROD-692 (V1A-T12b1; DD5-06): the end-of-list sentence is gone, so when the last page loads with Load more focused, focus moves to
// the first record of that page (the list's own roving focus) instead of falling to the page. Static check on the component (TSX is not
// importable by node:test); the E2E virtual-list spec covers the list behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('VirtualList: no end sentence, and the last page hands Load more focus to the last record', () => {
  const src = readFileSync(new URL('../../../src/renderer/components/VirtualList.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /End of available records/);
  assert.doesNotMatch(src, /endRef/);
  // code review 4: the first record of the page just loaded takes the focus, scrolled into view
  assert.match(src, /firstNew\.current = count/);
  assert.match(src, /if \(!hasMore && moreFocused\.current\) \{[\s\S]*?pendingFocus\.current = keys\[i\][\s\S]*?v\.scrollToIndex\(i, \{ align: 'auto' \}\)/);
});
