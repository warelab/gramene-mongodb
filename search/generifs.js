#!/usr/bin/env node
var Q = require('q');
var through2 = require('through2');
var _ = require('lodash')
var fs = require('fs');
var path = require('path');

// GeneRIFs live in redis keyed by the gene id of the release they were loaded for (the loader goes
// EntrezGene -> Ensembl id through the core's xrefs). A genome that is re-identified then matches
// nothing: release 70's tomato went from "Solyc09g064370.3" to "gene-Solyc09g064370.4", its new core
// carries no EntrezGene xrefs for a reload to key on, and all 386 tomato genes lost their curated
// publications without a word in any log.
//
// generif_id_crosswalk.tsv is <new_id>\t<old_id>[\t<species>]. A gene with no entry under its own id
// is looked up under the old id(s) listed for it. Only pairs whose identity has been checked belong
// in the file -- a GeneRIF is a statement about one gene, and a same-named model that changed
// sequence is not evidence it is still that gene.
//
// Optional: a missing file degrades to the old behaviour rather than breaking decorate.
var crosswalk = {};
var crosswalkFile = path.join(__dirname, 'generif_id_crosswalk.tsv');
if (fs.existsSync(crosswalkFile)) {
  fs.readFileSync(crosswalkFile, 'utf8').split('\n').forEach(function (line) {
    if (!line || line[0] === '#') return;
    var f = line.split('\t');
    if (f.length < 2 || !f[0] || !f[1]) return;
    (crosswalk[f[0]] = crosswalk[f[0]] || []).push(f[1]);
  });
} else {
  console.error('generifs: generif_id_crosswalk.tsv not found — no id fallback');
}

function getRedis(db) {
  var deferred = Q.defer();
  var client = require('redis').createClient();
  client.select(db, function(err) {
    if (err) throw err;
    console.error('generifs redis connection established');
    deferred.resolve(client);
  });
  return deferred.promise;
}

module.exports = function(db) {
  
  var redisPromise = getRedis(db);
  console.error('generifs id crosswalk with', Object.keys(crosswalk).length, 'genes');
  
  return through2.obj(function (gene, enc, done) {
    var that = this;

    function finish(jsonstrs) {
      if (gene.taxon_id !== 4565007) {
        jsonstrs.forEach(function (jsonstr) {
          if (!jsonstr) return;
          var generifs = JSON.parse(jsonstr);
          // console.error(gene._id, generifs);
          generifs.forEach(gr => {
            gene.xrefs.push({
              db: 'PUBMED',
              source: 'geneRIF',
              text: gr.geneRIF,
              ids: gr.pubmed
            })
          })
        });
      }
      that.push(gene);
      done();
    }
  
    redisPromise.then(function(client) {

      client.get(gene._id, function (err, jsonstr) {
        if (err) throw err;
        var olds = crosswalk[gene._id];
        if (jsonstr || !olds) return finish([jsonstr]);
        client.mget(olds, function (err, jsonstrs) {
          if (err) throw err;
          finish(jsonstrs);
        });
      });
    });
  });
}
module.exports.crosswalk = crosswalk;
