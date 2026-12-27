import { describe, expect, it } from 'vitest';

import { writeFilter, type SubscriptionFilter } from './realtime-filter.js';

describe('writeFilter', () => {
  it.each<[string, SubscriptionFilter, string | string[]]>([
    ['eq', { column: 'id', operator: 'eq', value: 1 }, 'id=eq.1'],
    ['neq', { column: 'done', operator: 'neq', value: true }, 'done=neq.true'],
    ['lt', { column: 'amount', operator: 'lt', value: 1.5 }, 'amount=lt.1.5'],
    ['lte', { column: 'day', operator: 'lte', value: '2026-12-31' }, 'day=lte.2026-12-31'],
    ['gt', { column: 'amount', operator: 'gt', value: -1 }, 'amount=gt.-1'],
    [
      'gte',
      { column: 'id', operator: 'gte', value: '9007199254740993' },
      'id=gte.9007199254740993',
    ],
    ['in', { column: 'id', operator: 'in', value: [1, 2] }, 'id=in.(1,2)'],
    [
      'values that hold the syntax of a list',
      { column: 'title', operator: 'in', value: ['a,b', 'say "hi"', 'c\\d', '(e)', ''] },
      String.raw`title=in.("a,b","say \"hi\"",c\d,(e),"")`,
    ],
    [
      // Only a list has quotes: elsewhere the value is all that follows the operator.
      'a single value, as it is',
      { column: 'title', operator: 'eq', value: 'a=b.c,"d"' },
      'title=eq.a=b.c,"d"',
    ],
    ['an empty text', { column: 'title', operator: 'eq', value: '' }, 'title=eq.'],
    ['a string, as before', 'owner=eq.42', 'owner=eq.42'],
    ['several', ['a=gt.1', { column: 'a', operator: 'lt', value: 5 }], ['a=gt.1', 'a=lt.5']],
  ])('writes %s', (_name, filter, expected) => {
    expect(writeFilter(filter)).toEqual(expected);
  });
});
