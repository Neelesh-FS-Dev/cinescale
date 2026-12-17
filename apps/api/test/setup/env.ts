import { Logger } from '@nestjs/common';

import { TEST_DEFAULTS, testDatabaseUrl } from './test-env';

// Applied before every test file imports application code.
process.env['TZ'] = 'UTC';
Object.assign(process.env, TEST_DEFAULTS);
process.env['DATABASE_URL'] = testDatabaseUrl();
// Keep test output readable: application logs are asserted on directly where they matter.
Logger.overrideLogger(false);
