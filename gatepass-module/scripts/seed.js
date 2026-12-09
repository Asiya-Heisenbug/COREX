'use strict';

const cfg = require('../src/config');
const { initialize, close } = require('../src/mongo');

async function main() {
  try {
    await initialize();
    console.log(`Initialized GatePass indexes and settings in MongoDB ${cfg.mongoDbName}.`);
    console.log('User accounts are not created or modified by this command.');
  } finally {
    await close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[db:init] failed:', error);
    process.exitCode = 1;
  });
}
