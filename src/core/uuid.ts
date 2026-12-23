const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether an id from outside (a URL, a cookie) is one Postgres accepts: anything else fails in the query itself. */
export const isUuid = (value: string): boolean => UUID.test(value);
