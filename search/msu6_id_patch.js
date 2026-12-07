#!/usr/bin/env node
/* msu6_id_patch.js -- put gene.MSU_id (a rice gene's MSU6 locus) into <db>.genes without
 * re-decorating.
 *
 * WHY
 * BAR's rice eFP (efp_rice/rice_mas) knows MSU6 locus names only, and gramene-search's eFP tab
 * reads gene.MSU_id before gene.alt_id. Release 70 docs have no MSU_id: since 0a44ab3,
 * search/msu6_adder.js puts RAP-DB's MSU7 loci into alt_id instead. The adder now also sets
 * MSU_id from search/OsNipp_IRGSP_MSU6_lut.json, so the next decorate writes the same values;
 * this patches the docs already loaded. Only <db>.genes needs it: the eFP tab reads the gene
 * doc from the API's /genes, not from Solr.
 *
 * WHAT IT WRITES
 *   MSU_id   the table's locus (a string), on the oryza_sativa docs whose _id the table lists.
 *            Nothing else in those docs changes, and no other doc is touched.
 *
 * It writes nothing without --apply. It looks docs up by _id, in batches, so it does not scan
 * the collection. A second run finds nothing to set.
 *
 * usage: node msu6_id_patch.js [--apply] [--db search70]
 *        MONGO_URL (default mongodb://localhost:27017), MONGO_DB (default search70)
 */
'use strict';

var MongoClient = require('mongodb').MongoClient;
var lut = require('./OsNipp_IRGSP_MSU6_lut.json');

var argv = process.argv.slice(2);
function opt(flag, dflt) {
  var i = argv.indexOf(flag);
  return i === -1 ? dflt : argv[i + 1];
}
var APPLY = argv.indexOf('--apply') !== -1;
var DB = opt('--db', process.env.MONGO_DB || 'search70');
var URL = process.env.MONGO_URL || 'mongodb://localhost:27017';
var RICE = 'oryza_sativa';
var BATCH = 1000;

function log() {
  console.error.apply(console, arguments);
}

(async function main() {
  var ids = Object.keys(lut);
  log('MSU6 table: %d rice genes', ids.length);

  var client = await MongoClient.connect(URL);
  var genes = client.db(DB).collection('genes');
  log('%s.genes holds ~%d documents', DB, await genes.estimatedDocumentCount());
  log(APPLY ? 'writing (--apply)' : 'dry run: nothing will be written (add --apply to write)');

  var stat = {missing: 0, notRice: 0, current: 0, add: 0, replace: 0, matched: 0, modified: 0};
  var examples = {missing: [], notRice: [], add: [], replace: []};
  function example(kind, text) {
    if (examples[kind].length < 5) { examples[kind].push(text); }
  }

  for (var i = 0; i < ids.length; i += BATCH) {
    var batch = ids.slice(i, i + BATCH);
    var docs = await genes.find({_id: {$in: batch}}, {projection: {system_name: 1, MSU_id: 1}}).toArray();
    var byId = {};
    docs.forEach(function (d) { byId[d._id] = d; });
    var ops = [];
    batch.forEach(function (id) {
      var d = byId[id];
      var want = lut[id].MSU_id;
      if (!d) { stat.missing++; example('missing', id); return; }
      if (d.system_name !== RICE) { stat.notRice++; example('notRice', id + ' (' + d.system_name + ')'); return; }
      if (d.MSU_id === want) { stat.current++; return; }
      if (d.MSU_id === undefined) {
        stat.add++;
        example('add', id + '  MSU_id ' + want);
      } else {
        stat.replace++;
        example('replace', id + '  MSU_id ' + JSON.stringify(d.MSU_id) + ' -> ' + want);
      }
      ops.push({updateOne: {filter: {_id: id, system_name: RICE}, update: {$set: {MSU_id: want}}}});
    });
    if (APPLY && ops.length) {
      var r = await genes.bulkWrite(ops, {ordered: false});
      stat.matched += r.matchedCount;
      stat.modified += r.modifiedCount;
    }
  }

  log('');
  log('table genes not in %s.genes:            %d', DB, stat.missing);
  log('table genes that are not %s (left): %d', RICE, stat.notRice);
  log('MSU_id already the table value:        %d', stat.current);
  log('MSU_id to add:                         %d', stat.add);
  log('MSU_id to replace (had another value): %d', stat.replace);
  Object.keys(examples).forEach(function (kind) {
    if (examples[kind].length) { log('  e.g. %s: %s', kind, examples[kind].join(', ')); }
  });

  if (!APPLY) {
    log('');
    log('dry run: nothing written');
  } else {
    log('');
    log('written: %d matched, %d modified', stat.matched, stat.modified);
    // verify by reading back, not by trusting the write
    var right = 0, rice = 0;
    for (var j = 0; j < ids.length; j += BATCH) {
      var back = await genes.find({_id: {$in: ids.slice(j, j + BATCH)}, system_name: RICE},
                                  {projection: {MSU_id: 1}}).toArray();
      rice += back.length;
      back.forEach(function (d) { if (d.MSU_id === lut[d._id].MSU_id) { right++; } });
    }
    log('VERIFIED by read-back: %d of the %d %s table genes have the table MSU_id', right, rice, RICE);
    if (right !== rice) { process.exitCode = 1; }
  }

  await client.close();
})().catch(function (err) {
  log('FAILED: %s', err && err.stack || err);
  process.exit(1);
});
