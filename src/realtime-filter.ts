/**
 * Filters of row changes, written as `baseveo-realtime` reads them: `column=operator.value`. The
 * server checks them, and refuses a subscription with `invalid_filter`.
 * @module
 */
import { listLiteral, type FilterValue } from './rest.js';

/**
 * Keeps the changes of the rows whose column compares with a value. Postgres compares, as the
 * column's type. A `NULL` column matches no filter, not even `neq`.
 */
export type RealtimeFilter =
  | {
      column: string;
      /** Equal, different, less, at most, greater, at least. */
      operator: 'eq' | 'neq' | 'lt' | 'lte' | 'gt' | 'gte';
      value: FilterValue;
    }
  | {
      column: string;
      /** One of 1 to 100 values. */
      operator: 'in';
      value: readonly FilterValue[];
    };

/** One filter, or up to 10 that must all hold. A string goes to the server as it is. */
export type SubscriptionFilter = string | RealtimeFilter | readonly (string | RealtimeFilter)[];

/** Writes `filter` for the server. A single one stays a string, the only form of older servers. */
export function writeFilter(filter: SubscriptionFilter): string | string[] {
  // Array.isArray does not narrow a readonly array.
  if (typeof filter === 'string' || 'column' in filter) {
    return writeCondition(filter);
  }
  return filter.map(writeCondition);
}

function writeCondition(filter: string | RealtimeFilter): string {
  if (typeof filter === 'string') {
    return filter;
  }
  const value = filter.operator === 'in' ? listLiteral(filter.value) : String(filter.value);
  return `${filter.column}=${filter.operator}.${value}`;
}
