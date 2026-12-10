#!/usr/bin/env node
// add_genome.js — add ONE genome to an existing maps + taxonomy pair, leaving every other
// document as it is.
//
//   node add_genome.js <core database>            # dry run: print what would be written
//   node add_genome.js <core database> --apply
//
// Why this exists. load.js rebuilds both collections from every core in ensembl_db_info.json,
// which needs all of those databases to still be on the MySQL host. For grapevine v5 they are
// not: 29 of its 39 cores (the *_core_4_87_* set) were dropped from cabot after the build, so
// load.js can no longer run there at all. A full reload would also discard what later stages
// wrote onto these documents (25_reactome stamps taxonomy.reactomePrefix).
//
// It produces exactly what load.js would have produced for this genome, given that the core is
// listed AFTER every other core of the same NCBI taxon in ensembl_db_info.json:
//   * the map document comes from load.js's own getMaps();
//   * taxon_id is <NCBI taxon> * 1000 + n, n being the next unused offset for that taxon --
//     load.js numbers the genomes of one taxon in list order, so "last in the list" and "next
//     offset" are the same thing, and that is asserted rather than assumed;
//   * left_index, anchor_taxon_id and in_compara follow load.js's updateMaps();
//   * the taxonomy child node is built the same way and num_genes is added to every ancestor.
// No reactomePrefix is written: 25_reactome owns that field and requires a pathway hierarchy for
// any genome carrying one.
//
// Limits, all refused rather than guessed at: the NCBI taxon must already be in the taxonomy
// collection (a new species needs its lineage from compara's ncbi_taxa tables -- use load.js),
// and the genome's _id, system_name and db must all be unused.
'use strict';
var info = require('../ensembl_db_info.json');
var collections = require('gramene-mongodb-config');
var loader = require('./load');

function die(msg) { console.error('FATAL: ' + msg); process.exit(1); }

async function main() {
  var dbName = process.argv[2];
  var apply = process.argv.indexOf('--apply') > 1;
  if (!dbName || dbName.indexOf('--') === 0) die('usage: add_genome.js <core database> [--apply]');

  var listIdx = info.cores.findIndex(function (c) { return c.database === dbName; });
  if (listIdx < 0) die(dbName + ' is not in ensembl_db_info.json cores[] -- add it there first, as the LAST entry');

  var maps = await loader.getMaps(info.cores[listIdx]);
  if (maps.length !== 1) die('expected one genome in ' + dbName + ', found ' + maps.length);
  var map = maps[0];
  var base = map.taxon_id;                       // real NCBI taxon, as read from the core's meta

  var mapsColl = await collections.maps.mongoCollection();
  var taxColl = await collections.taxonomy.mongoCollection();

  var clash = await mapsColl.find({ $or: [{ _id: map._id }, { system_name: map.system_name }, { db: map.db }] }).toArray();
  if (clash.length) die('already in maps: ' + clash.map(function (m) { return m._id + ' / ' + m.system_name + ' / ' + m.db; }).join('; '));

  var baseNode = await taxColl.findOne({ _id: base });
  if (!baseNode) die('NCBI taxon ' + base + ' is not in the taxonomy collection; a new species needs load.js');

  // Next offset for this taxon, and proof that a from-scratch load.js would agree.
  var siblings = await mapsColl.find({ anchor_taxon_id: base, type: 'genome' }).toArray();
  var offsets = siblings.map(function (m) { return m.taxon_id - base * 1000; }).sort(function (a, b) { return a - b; });
  offsets.forEach(function (o, i) {
    if (o !== i + 1) die('taxon ' + base + ' offsets are not contiguous (' + offsets.join(',') + '); refusing to guess the next one');
  });
  var siblingDbs = {};
  siblings.forEach(function (m) { siblingDbs[m.db] = true; });
  var later = info.cores.slice(listIdx + 1).filter(function (c) { return siblingDbs[c.database]; });
  if (later.length) {
    die(dbName + ' is listed BEFORE ' + later.map(function (c) { return c.database; }).join(', ') +
        ' in ensembl_db_info.json. load.js numbers the genomes of one taxon in list order, so a full ' +
        'reload would give it one of their taxon ids. Move it after them.');
  }
  var offset = offsets.length + 1;
  var taxonId = base * 1000 + offset;
  if (await taxColl.findOne({ _id: taxonId })) die('taxonomy already has ' + taxonId);

  var compara = await loader.connectWithRetry(info.compara);
  var inCompara, leftIndex;
  try {
    var r1 = await compara.query('SELECT COUNT(*) AS n FROM genome_db WHERE genome_component IS NULL AND name = ?', [map.system_name]);
    inCompara = r1[0][0].n > 0;
    var r2 = await compara.query('SELECT left_index FROM ncbi_taxa_node WHERE taxon_id = ?', [base]);
    if (!r2[0].length) die('compara ncbi_taxa_node has no row for taxon ' + base);
    leftIndex = r2[0][0].left_index + 0.001 * offset;      // same expression as load.js updateMaps()
  } finally {
    compara.end();
  }

  map.left_index = leftIndex;
  map.anchor_taxon_id = base;
  map.in_compara = inCompara;
  map.taxon_id = taxonId;

  var node = {
    _id: taxonId,
    is_a: [base],
    rank: 'genome',
    namespace: 'ncbi_taxonomy',
    id: 'NCBITaxon:' + taxonId,
    num_genes: map.num_genes,
    synonym: [],
    subset: inCompara ? ['gramene', 'compara'] : ['gramene'],
    name: map.display_name,
    left_index: leftIndex,
    ancestors: [taxonId].concat(baseNode.ancestors)
  };

  var shown = Object.assign({}, map, { regions: map.regions.names.length + ' regions, e.g. ' + map.regions.names.slice(0, 3).join(',') });
  console.log('map:      ' + JSON.stringify(shown));
  console.log('taxonomy: ' + JSON.stringify(node));
  console.log('ancestors gaining ' + map.num_genes + ' genes: ' + baseNode.ancestors.length +
              (inCompara ? ' (and the "compara" subset)' : ''));
  console.log('siblings on taxon ' + base + ': ' + siblings.length + ' (offsets 1..' + offsets.length + '), so this one is ' + taxonId);

  if (!apply) {
    console.log('DRY RUN -- nothing written. Re-run with --apply.');
  } else {
    await mapsColl.insertOne(map);
    await taxColl.insertOne(node);
    var update = { $inc: { num_genes: map.num_genes } };
    if (inCompara) update.$addToSet = { subset: 'compara' };
    var res = await taxColl.updateMany({ _id: { $in: baseNode.ancestors } }, update);
    console.log('APPLIED: 1 map, 1 taxonomy node, ' + res.modifiedCount + ' ancestors updated');
    if (res.modifiedCount !== baseNode.ancestors.length) die('expected to update ' + baseNode.ancestors.length + ' ancestors');
  }
  collections.closeMongoDatabase();
}

main().catch(function (e) { console.error(e); process.exit(1); });
