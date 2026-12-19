/**
 * Adds a knowledge pack to the knowledge base. Existing items are kept as they are.
 * Usage: npm run import:knowledge -- data/the-surfer-knowledge.json
 */
import fs from 'node:fs';
import mongoose from 'mongoose';
import { config } from './config.js';
import { importKnowledge } from './services/knowledgeImport.js';

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Name the file: npm run import:knowledge -- data/the-surfer-knowledge.json');
  const pack = JSON.parse(fs.readFileSync(file, 'utf8'));
  await mongoose.connect(config.mongoUri);
  const { added, kept, conflicts } = await importKnowledge(pack);
  console.log(`${mongoose.connection.name}: ${added} items added, ${kept} were already there, ${conflicts} website conflicts saved.`);
  await mongoose.disconnect();
}

main().catch((err) => { console.error(err.message); process.exit(1); });
