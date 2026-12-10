#!/usr/bin/env node
// rebin_rerank.js — recompute the two gene fields that depend on the WHOLE genome set, in place:
//   bins         global bin numbers. gramene-bins-client numbers bins across every genome in
//                taxon_id order, so adding or removing a genome renumbers the bins of every genome
//                whose taxon_id sorts after it.
//   species_idx  the display rank from ./species_rank.js.
//
//   node rebin_rerank.js            # dry run: per-genome counts of what would change
//   node rebin_rerank.js --apply
//
// For use after maps/add_genome.js (or any edit to species_rank.js) on a site that is already
// built, instead of re-running 50_genes_decorate over every genome. It calls the same two modules
// decorate.js does -- ./bin_adder with the same sizes and ./species_rank -- so the values are the
// ones a full decorate would write; nothing else on the document is read or touched. A dry run
// against an unchanged genome set must therefore report zero changes, which is the check that this
// script and decorate.js still agree.
//
// The Solr genes core carries its own copies of both (plus gene_idx, which follows species_idx),
// so 60_solr_genes has to run afterwards.
'use strict';
var through2 = require('through2');
var collections = require('gramene-mongodb-config');
var rankFor = require('./species_rank').rankFor;
// MUST match decorate.js
var binAdder = require('./bin_adder')({fixed:[100,200,500,1000],uniform:[1,2,5,10]});

var apply = process.argv.indexOf('--apply') > 1;
var BATCH = 2000;

function sameBins(a, b) {
  if (!a || !b) return false;
  var ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (var i = 0; i < kb.length; i++) {
    if (a[kb[i]] !== b[kb[i]]) return false;
  }
  return true;
}

collections.genes.mongoCollection().then(function (genes) {
  var stats = {};          // system_name -> {n, bins, rank}
  var ops = [], seen = 0, written = 0, pending = Promise.resolve();

  function flush() {
    if (!ops.length) return;
    var batch = ops; ops = [];
    pending = pending.then(function () {
      return genes.bulkWrite(batch, {ordered: false}).then(function (r) { written += r.modifiedCount; });
    });
  }

  var stash = through2.obj(function (gene, enc, done) {
    if (typeof gene.taxon_id !== 'number' || !gene.location) {
      console.error('FATAL: ' + gene._id + ' arrived without taxon_id/location -- projection not applied?');
      process.exit(1);
    }
    gene.__oldBins = gene.bins;          // bin_adder replaces gene.bins
    this.push(gene);
    done();
  });

  var compare = through2.obj(function (gene, enc, done) {
    var s = stats[gene.system_name] || (stats[gene.system_name] = {n: 0, bins: 0, rank: 0});
    s.n++;
    var set = {};
    if (!sameBins(gene.__oldBins, gene.bins)) { set.bins = gene.bins; s.bins++; }
    var rank = rankFor(gene);
    if (rank !== gene.species_idx) { set.species_idx = rank; s.rank++; }
    if (apply && Object.keys(set).length) {
      ops.push({updateOne: {filter: {_id: gene._id}, update: {$set: set}}});
      if (ops.length >= BATCH) flush();
    }
    if (++seen % 200000 === 0) console.error('  ' + seen + ' genes examined');
    // backpressure: do not let unwritten batches pile up
    if (ops.length === 0 && apply) { pending.then(function () { done(); }, done); } else { done(); }
  });

  // .project(), not a {projection:} option: gramene-mongodb-config pins an old driver whose
  // find() takes the FIELDS as its second argument, so {projection:{...}} silently selects a field
  // called "projection" and every document arrives as {_id} alone. bin_adder then throws inside a
  // promise on the missing taxon_id and the pipeline deadlocks without a word.
  var cursor = genes.find({}).project({taxon_id: 1, system_name: 1, location: 1, bins: 1, species_idx: 1});
  var src = (typeof cursor.stream === 'function') ? cursor.stream() : cursor;
  src.pipe(stash).pipe(binAdder).pipe(compare);
  compare.resume();
  compare.on('finish', function () {
    flush();
    pending.then(function () {
      var tb = 0, tr = 0, tn = 0;
      console.log(['system_name', 'genes', 'bins_changed', 'species_idx_changed'].join('\t'));
      Object.keys(stats).sort().forEach(function (k) {
        var s = stats[k]; tn += s.n; tb += s.bins; tr += s.rank;
        console.log([k, s.n, s.bins, s.rank].join('\t'));
      });
      console.log(['TOTAL', tn, tb, tr].join('\t'));
      console.log(apply ? 'APPLIED: ' + written + ' documents modified' : 'DRY RUN -- nothing written. Re-run with --apply.');
      collections.closeMongoDatabase();
      setTimeout(function () { process.exit(0); }, 200);
    }, function (e) { console.error(e); process.exit(1); });
  });
});
