import { KnowledgeItem, Setting } from '../models/index.js';

/**
 * Put a knowledge pack (a file in backend/data) into the knowledge base: { source, items, websiteConflicts }.
 * It can run again: an item that is already there keeps the team's own changes, only missing items are added.
 */
export async function importKnowledge({ source, items, websiteConflicts = [] }) {
  const there = new Set((await KnowledgeItem.find({ source }).select('title').lean()).map((k) => k.title));
  const missing = items.filter((i) => !there.has(i.title));
  await KnowledgeItem.insertMany(missing.map(({ title, content, tags, section, handoff }) => ({ title, content, tags, section, handoff, source })));
  const settings = await Setting.get();
  settings.websiteConflicts = websiteConflicts;
  await settings.save();
  return { added: missing.length, kept: items.length - missing.length, conflicts: websiteConflicts.length };
}
