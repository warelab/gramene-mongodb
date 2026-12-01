#!/usr/bin/env node
// synteny/load.js — load the compara database's synteny blocks into the `synteny` collection.
//
// Why a collection: the Ensembl REST API has no synteny endpoint (it can list which species pairs
// have synteny, not fetch the blocks), so the only place the blocks could be read from was MySQL.
//
// Source: compara `synteny_region` (one row per block) + `dnafrag_region` (one row per side),
// joined to `dnafrag` and `genome_db`. A block is two intervals, one in each of two genomes.
//
// Documents are DIRECTIONAL: each block is stored twice, once from each side, so that "what is
// syntenic to this region" is one indexed query whichever genome is asked about.
//   { _id: "<block>_<side>", block, analysis, system_name, taxon_id,
//     location: { map, region, start, end, strand },      // this side — same shape as genes.location
//     target:   { system_name, map, region, start, end, strand },
//     target_system_name, target_map,                      // top-level copies: the API filters on equality
//     orientation }                                        // 1 collinear, -1 inverted, 0 not recorded
//
// Orientation, and what a strand of 0 means. Strands are stored as compara has them, and they
// are not always +1/-1. Measured 2026-12-01 by correlating the positions of orthologous genes on
// the two sides of a block:
//   - the site comparas (sorghum, maize, grapevine) never use -1; one side is 1 or 0, and 0
//     means REVERSED: 25 of 25 blocks with a 0 had reversed gene order, 28 of 28 with 1/1 the same;
//   - the plants compara (v70) uses -1 for reversed (3 of 3), and its few blocks with a 0 are
//     mixed (20 reversed, 5 the same of 25): there 0 is "not recorded".
// So: a compara with no -1 anywhere encodes reverse as 0; otherwise 0 is unknown.
// `location` deliberately mirrors genes.location, because the API's existing location query
// (l=map:region:start:end) then does the overlap search with no new server code.
//
// What is checked, and why it is strict. Every genome of every block must be a genome of this
// site (maps.system_name) on the SAME assembly (maps.assembly_default == genome_db.assembly),
// and no interval may run past its sequence. Coordinates on another assembly would look valid
// and be wrong, so a mismatch stops the load rather than being skipped (ALLOW_SYNTENY_SKIP=1
// loads the rest and reports what was left out). On 2026-12-01 all four sites with synteny
// passed with nothing to skip.
//   - Regions are NOT required to be in maps.regions: that lists karyotype chromosomes only, and
//     blocks on unplaced scaffolds (43% of grapevine's) are valid.
//   - A block must have exactly two intervals. The sorghum compara has 10 with one; they are
//     dropped and counted.
//   - Site comparas leave method_link_species_set.name empty, so the pair comes from the genomes.
//
// A compara with no SYNTENY analyses (the rice site) is not an error: the collection is left
// empty. The new collection is built beside the old one and renamed over it, so a live site
// never serves a half-loaded or empty collection.
//
// usage: node load.js [--dry]      (compara from ../ensembl_db_info.json, mongo from gramene-mongodb-config)
'use strict';
const mysql = require('mysql2/promise');
const { MongoClient } = require('mongodb');
const compara = require('../ensembl_db_info.json').compara;
const mongoCfg = require('gramene-mongodb-config').getMongoConfig();
const DRY = process.argv.includes('--dry');
const ALLOW_SKIP = process.env.ALLOW_SYNTENY_SKIP === '1';
const die = (msg) => { console.error(`FATAL: ${msg}`); process.exit(1); };

(async () => {
  const my = await mysql.createConnection({ connectTimeout: 30000, host: compara.host, port: compara.port || 3306, user: compara.user, password: compara.password || '' });
  const db = compara.database;
  const [[{ analyses }]] = await my.query(
    "SELECT COUNT(*) analyses FROM ??.method_link_species_set mlss JOIN ??.method_link ml USING (method_link_id) WHERE ml.type = 'SYNTENY'", [db, db]);
  const [rows] = analyses ? await my.query(
    `SELECT sr.synteny_region_id block, sr.method_link_species_set_id analysis, g.name genome, g.assembly,
            d.name region, d.length region_length, dr.dnafrag_start start, dr.dnafrag_end end, dr.dnafrag_strand strand
       FROM ??.synteny_region sr
       JOIN ??.dnafrag_region dr USING (synteny_region_id)
       JOIN ??.dnafrag d USING (dnafrag_id)
       JOIN ??.genome_db g ON g.genome_db_id = d.genome_db_id
      ORDER BY sr.synteny_region_id, g.name, d.name, dr.dnafrag_start`, [db, db, db, db]) : [[]];
  await my.end();
  console.log(`${db} on ${compara.host}: ${analyses} synteny analyses, ${rows.length} intervals`);

  const client = await MongoClient.connect(`mongodb://${mongoCfg.host}:${mongoCfg.port}`);
  const mdb = client.db(mongoCfg.db);
  const maps = new Map((await mdb.collection('maps').find({ type: 'genome' }, { projection: { system_name: 1, assembly_default: 1, taxon_id: 1 } }).toArray()).map((m) => [m.system_name, m]));
  if (!maps.size) die(`no genome maps in ${mongoCfg.db} — run the maps stage first`);
  if (rows.length && ![...maps.values()].some((m) => m.assembly_default)) die(`maps in ${mongoCfg.db} have no assembly_default — rebuild maps with the current loader (or backfill it) first`);

  // ---- validate genomes once ----
  const genomeAsm = new Map();
  for (const r of rows) if (!genomeAsm.has(r.genome)) genomeAsm.set(r.genome, r.assembly);
  const bad = new Map();
  for (const [g, asm] of genomeAsm) {
    const m = maps.get(g);
    if (!m) bad.set(g, 'not a genome of this site');
    else if (m.assembly_default !== asm) bad.set(g, `assembly ${asm} in compara, ${m.assembly_default} on this site`);
  }
  const overrun = rows.filter((r) => r.start < 1 || r.end > r.region_length || r.end < r.start);
  if (overrun.length) die(`${overrun.length} intervals fall outside their sequence, e.g. ${overrun[0].genome} ${overrun[0].region}:${overrun[0].start}-${overrun[0].end} (length ${overrun[0].region_length})`);
  if (bad.size && !ALLOW_SKIP) {
    die(`${bad.size} genome(s) in the synteny data do not match this site:\n` + [...bad].map(([g, why]) => `    ${g}: ${why}`).join('\n') +
        '\n  Their coordinates may be on another assembly. Set ALLOW_SYNTENY_SKIP=1 to load the other blocks.');
  }

  // ---- blocks -> directional documents ----
  const blocks = new Map();
  for (const r of rows) (blocks.get(r.block) || blocks.set(r.block, []).get(r.block)).push(r);
  const docs = [], pairs = new Map(), genomes = new Set();
  let malformed = 0, skipped = 0;
  const side = (r) => ({ map: maps.get(r.genome)._id, region: String(r.region), start: r.start, end: r.end, strand: r.strand });
  const zeroIsReverse = !rows.some((r) => r.strand === -1);
  const sign = (s) => (s > 0 ? 1 : s < 0 ? -1 : zeroIsReverse ? -1 : 0);
  const orient = { 1: 0, '-1': 0, 0: 0 };
  for (const [block, sides] of blocks) {
    if (sides.length !== 2) { malformed++; continue; }
    if (sides.some((s) => bad.has(s.genome))) { skipped++; continue; }
    const [a, b] = sides;
    const key = [a.genome, b.genome].sort().join(' ~ ');
    pairs.set(key, (pairs.get(key) || 0) + 1);
    genomes.add(a.genome); genomes.add(b.genome);
    [[a, b], [b, a]].forEach(([x, y], i) => docs.push({
      _id: `${block}_${i}`, block, analysis: x.analysis,
      system_name: x.genome, taxon_id: maps.get(x.genome).taxon_id,
      location: side(x),
      target: { system_name: y.genome, ...side(y) },
      target_system_name: y.genome, target_map: maps.get(y.genome)._id,
      orientation: sign(x.strand) * sign(y.strand),
    }));
    orient[sign(a.strand) * sign(b.strand)]++;
  }
  const nBlocks = docs.length / 2;
  console.log(`${nBlocks} blocks in ${pairs.size} genome pairs across ${genomes.size} of ${maps.size} site genomes` +
              `${malformed ? ` | ${malformed} malformed blocks dropped (not exactly two intervals)` : ''}` +
              `${skipped ? ` | ${skipped} blocks SKIPPED for ${bad.size} mismatched genome(s): ${[...bad.keys()].join(', ')}` : ''}`);
  if (analyses && !nBlocks) die('the compara has synteny analyses but no block could be loaded');
  if (nBlocks) console.log(`orientation: ${orient[1]} collinear, ${orient['-1']} inverted, ${orient[0]} not recorded` +
                           ` (a strand of 0 is read as ${zeroIsReverse ? 'reversed: this compara never uses -1' : 'unknown: this compara uses -1 for reversed'})`);

  if (DRY) { console.log('--dry: nothing written'); await client.close(); return; }

  // ---- build beside, then swap ----
  const tmp = mdb.collection('synteny_loading');
  await tmp.drop().catch(() => {});
  for (let i = 0; i < docs.length; i += 5000) await tmp.insertMany(docs.slice(i, i + 5000), { ordered: false });
  if (!docs.length) await mdb.createCollection('synteny_loading');
  await tmp.createIndex({ 'location.map': 1, 'location.region': 1, 'location.start': 1 });
  await tmp.createIndex({ system_name: 1, target_system_name: 1 });
  await tmp.createIndex({ block: 1 });
  const n = await tmp.countDocuments();
  if (n !== docs.length) die(`wrote ${n} documents, expected ${docs.length}; the old synteny collection was left in place`);
  await tmp.rename('synteny', { dropTarget: true });
  console.log(`synteny: ${n} documents (${nBlocks} blocks x 2 sides) in ${mongoCfg.db}`);
  await client.close();
})().catch((e) => die(e.stack || String(e)));
