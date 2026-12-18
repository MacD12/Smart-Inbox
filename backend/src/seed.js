/**
 * Seeds the knowledge base, default settings and a few demo conversations.
 * Usage: npm run seed            (keeps existing data)
 *        npm run seed -- --reset (wipes the database first)
 */
import mongoose from 'mongoose';
import { config } from './config.js';
import { KnowledgeItem, Setting } from './models/index.js';
import { processInbound } from './services/pipeline.js';

const KNOWLEDGE = [
  { title: 'Opening hours', tags: ['hours', 'open', 'time'], content: 'We are open Monday to Friday, 9am to 6pm (Sri Lanka time). Messages after hours are answered the next working day.' },
  { title: 'Services', tags: ['services', 'website', 'design'], content: 'We build websites, web apps and online stores, run social media content, and offer website hosting and maintenance plans.' },
  { title: 'Website price range', tags: ['price', 'quote', 'website', 'cost'], content: 'Business websites start from LKR 75,000. Online stores start from LKR 150,000. We send an exact quotation after a short call about your needs.' },
  { title: 'Payment methods', tags: ['payment', 'bank', 'invoice', 'pay'], content: 'You can pay by bank transfer or card. Invoices are emailed from our system; please send the payment receipt by replying to the invoice email.' },
  { title: 'Hosting and maintenance', tags: ['hosting', 'maintenance', 'support'], content: 'Hosting plans include SSL, daily backups and monthly updates. Urgent support requests are handled within 4 working hours.' },
  { title: 'Office location', tags: ['location', 'address', 'office'], content: 'We work remotely across Sri Lanka and meet clients online. In-person meetings in Colombo can be arranged on request.' },
];

const DEMO = [
  { channel: 'whatsapp', from: { phone: '94771234567', name: 'Nimal Perera' }, text: 'Hi, what are your opening hours?' },
  { channel: 'email', from: { email: 'amaya@example.com', name: 'Amaya Silva' }, subject: 'Website quotation', text: 'Hello, I am interested in a new website for my bakery. What is the price for a business website?' },
  { channel: 'whatsapp', from: { phone: '94719876543', name: 'Kasun' }, text: 'machan mata website ekak ona, kiyada price eka?' },
  { channel: 'email', from: { email: 'ruwan@example.com', name: 'Ruwan Fernando' }, subject: 'Site down!', text: 'Our website is not working since this morning, customers see an error. Please help urgently.' },
  { channel: 'email', from: { email: 'dilani@example.com', name: 'Dilani Jayasinghe' }, subject: 'Very disappointed', text: 'I am not happy with the delay on our project. This is the third time the deadline moved. I want a refund.' },
  { channel: 'whatsapp', from: { phone: '94701112233', name: 'Shehan' }, text: 'Hi, any update on the status of our online store project? When will it be ready?' },
  { channel: 'email', from: { email: 'promo@spam.example', name: 'Prize Team' }, subject: 'You have won!', text: 'Congratulations, you have won the lottery! Click here to claim your prize.' },
];

async function main() {
  await mongoose.connect(config.mongoUri);
  if (process.argv.includes('--reset')) {
    await mongoose.connection.dropDatabase();
    console.log('Database reset.');
  }
  if ((await KnowledgeItem.countDocuments()) === 0) {
    await KnowledgeItem.insertMany(KNOWLEDGE);
    console.log(`Added ${KNOWLEDGE.length} knowledge items.`);
  }
  const settings = await Setting.get();
  settings.channelModes = { email: 'auto', whatsapp: 'auto' };
  settings.autoSendCategories = ['faq'];
  // Demo: keep business hours wide so the away message doesn't hide the main flow.
  settings.businessHours = { timezone: 'Asia/Colombo', start: '00:00', end: '23:59', days: [0, 1, 2, 3, 4, 5, 6] };
  await settings.save();
  for (const msg of DEMO) {
    const r = await processInbound(msg, { source: 'test' }); // answered at once, no WhatsApp quiet period
    console.log(`- ${msg.channel.padEnd(8)} ${r.analysis.category.padEnd(14)} -> ${r.decision.action.padEnd(9)} ${r.decision.reason}`);
  }
  await mongoose.disconnect();
}

main().catch((err) => { console.error(err); process.exit(1); });
