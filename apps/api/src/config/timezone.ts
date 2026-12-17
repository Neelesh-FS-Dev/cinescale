/**
 * Pins the process to UTC before any Date is created. The Postgres driver serialises and parses
 * timestamptz values relative to the process timezone, so a machine in another zone (e.g. IST)
 * silently shifts every reservation expiry by its UTC offset. Containers run in UTC anyway;
 * this makes local development behave the same way.
 */
process.env['TZ'] = 'UTC';
