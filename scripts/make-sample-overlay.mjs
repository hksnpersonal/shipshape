/**
 * Writes a sample private overlay and dummy PDF documents, so the private build can be
 * demonstrated without any real traveller data.
 *
 *   node scripts/make-sample-overlay.mjs "<Europe Trips dir>"
 *
 * Only the shape comes from `shipshape-private.real.json` in that folder (which bookings
 * carry references and passengers, the essentials' ids, kinds and labels, and each
 * document's kind and attachment). Every value written is made up: two fictional
 * travellers, references seeded from the booking id, numbers in the ACMA fiction range and
 * one single-page placeholder PDF per document under `Sample documents/`.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';

const [dirArg] = process.argv.slice(2);
if (!dirArg) {
  console.error('Usage: node scripts/make-sample-overlay.mjs "<Europe Trips dir>"');
  process.exit(1);
}
const dir = path.resolve(dirArg);
const realPath = path.join(dir, 'shipshape-private.real.json');
if (!existsSync(realPath)) {
  console.error('Missing shipshape-private.real.json: back up the real overlay first.');
  process.exit(1);
}

const TRAVELLERS = ['Alex Carter', 'Jamie Lin'];
const PUBLIC_EMERGENCY = new Set(['112', '000', '911', '999', '117', '118', '144', '17', '15']);
const SAMPLE_DIR = 'Sample documents';

const digest = (seed) => createHash('sha256').update(seed).digest();
const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const fakeReference = (seed) =>
  Array.from(digest(`ref:${seed}`).subarray(0, 6), (b) => ALNUM[b % ALNUM.length]).join('');
const fakeTicket = (seed) =>
  `99${Array.from(digest(`tkt:${seed}`).subarray(0, 10), (b) => b % 10).join('')}`;
const fakeSeat = (seed) => {
  const [a, b] = digest(`seat:${seed}`);
  return `${(a % 40) + 1}${'ABCD'[b % 4]}`;
};

// Plain ASCII only: the PDF writer below does no font encoding.
const ascii = (text) =>
  text
    .replace(/→/g, 'to')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const fileSafe = (text) => ascii(text).replace(/[\\/:*?"<>|]/g, '-');

const wrap = (text, width) => {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
};

/** One A4 page of Helvetica text, with a correct xref table. */
function makePdf(lines) {
  const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  let y = 740;
  let content = '';
  for (const { text, size } of lines) {
    content += `BT /F1 ${size} Tf 50 ${y} Td (${esc(text)}) Tj ET\n`;
    y -= size + 10;
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const real = JSON.parse(readFileSync(realPath, 'utf8'));

// Vite loads the TypeScript seed with the project's `@/` alias, as make-private-trip does.
const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
  logLevel: 'error',
});
try {
  const { europe2026 } = await server.ssrLoadModule('/src/seed/europe-2026/index.ts');
  const seedBookings = new Map(europe2026.bundle.bookings.map((b) => [b.id, b]));

  // Real names are read only to spot essentials whose label mentions one.
  const realWords = (real.trip?.travellerNames ?? [])
    .flatMap((n) => n.split(/\s+/))
    .filter((w) => w.length > 1)
    .map((w) => w.toLowerCase());
  const mentionsRealName = (label) => realWords.some((w) => label.toLowerCase().includes(w));

  let phoneCount = 0;
  let textCount = 0;
  const essentials = (real.trip?.essentials ?? []).map((e) => {
    const label = mentionsRealName(e.label) ? `Insurance (${TRAVELLERS[0]})` : e.label;
    const digits = String(e.value).replace(/\s+/g, '');
    let value;
    if (e.kind === 'phone' && PUBLIC_EMERGENCY.has(digits)) value = e.value;
    else if (e.kind === 'phone') {
      phoneCount += 1;
      value = `+61 491 570 1${String(phoneCount).padStart(2, '0')}`;
    } else if (String(e.value).includes('@')) value = `sample${++textCount}@example.com`;
    else if (e.kind === 'url') value = `https://example.com/sample-${++textCount}`;
    else value = `SAMPLE-POLICY-${String(++textCount).padStart(4, '0')}`;
    return { id: e.id, label, value, kind: e.kind };
  });

  const bookings = {};
  const bookingFacts = new Map();
  for (const [id, r] of Object.entries(real.bookings ?? {})) {
    const patch = {};
    const facts = { reference: undefined, tickets: [] };
    if (r.reference) {
      facts.reference = fakeReference(id);
      patch.reference = facts.reference;
    }
    if (r.passengers?.length) {
      patch.passengers = r.passengers.map((p, i) => {
        const fake = { name: TRAVELLERS[i % TRAVELLERS.length] };
        if (p.seat) fake.seat = fakeSeat(`${id}:${i}`);
        if (p.coach) fake.coach = String((i % 9) + 1);
        if (p.ticketNumber) fake.ticketNumber = fakeTicket(`${id}:${i}`);
        if (fake.ticketNumber) facts.tickets.push(`${fake.name}: ${fake.ticketNumber}`);
        return fake;
      });
    }
    bookings[id] = patch;
    bookingFacts.set(id, facts);
  }

  mkdirSync(path.join(dir, SAMPLE_DIR), { recursive: true });
  const usedNames = new Set();
  const documents = (real.documents ?? []).map((d) => {
    const booking = d.attachTo?.kind === 'booking' ? seedBookings.get(d.attachTo.id) : undefined;
    const facts = booking ? bookingFacts.get(booking.id) : undefined;
    const label = { ticket: 'ticket', confirmation: 'confirmation', insurance: 'insurance' }[
      d.kind
    ];
    let base;
    if (booking) base = `${fileSafe(booking.title)} - ${label ?? 'document'}`;
    else if (d.kind === 'insurance') base = 'Travel insurance certificate';
    else if (d.kind === 'id') base = `Passport copy - ${TRAVELLERS[0]}`;
    else base = 'Travel document';
    let display = `${base} (sample)`;
    for (let n = 2; usedNames.has(display); n += 1) display = `${base} ${n} (sample)`;
    usedNames.add(display);

    const lines = [
      { text: 'SAMPLE - NOT A REAL DOCUMENT', size: 26 },
      { text: '', size: 8 },
      ...wrap(display, 70).map((text) => ({ text, size: 14 })),
    ];
    const add = (text) => lines.push(...wrap(ascii(text), 80).map((t) => ({ text: t, size: 12 })));
    if (d.kind === 'id') add(`${base.split(' - ')[0]} - sample placeholder`);
    if (booking) {
      add(`Booking: ${booking.title}`);
      add(`Date: ${booking.date}`);
    } else {
      add('Trip: Europe 2026 (sample)');
    }
    const names = facts?.tickets.length ? [] : TRAVELLERS;
    for (const name of names) add(`Traveller: ${name}`);
    if (facts?.reference) add(`Reference: ${facts.reference}`);
    for (const ticket of facts?.tickets ?? []) add(`Ticket ${ticket}`);

    const file = `${display}.pdf`;
    writeFileSync(path.join(dir, SAMPLE_DIR, file), makePdf(lines));
    const doc = { file: `${SAMPLE_DIR}/${file}`, kind: d.kind, attachTo: d.attachTo };
    return doc;
  });

  const overlay = {
    trip: { name: 'Europe 2026 (sample)', travellerNames: TRAVELLERS, essentials },
    bookings,
    documents,
  };
  writeFileSync(path.join(dir, 'shipshape-private.json'), JSON.stringify(overlay, null, 2));
  console.log(
    `Wrote sample overlay: ${Object.keys(bookings).length} bookings, ${essentials.length} essentials, ${documents.length} documents`,
  );
} finally {
  await server.close();
}
