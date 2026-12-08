#!/usr/bin/env node
var through2 = require('through2');
var _ = require('lodash');
var fs = require('fs');
var path = require('path');
// alt_id_crosswalk.tsv is <gene_id>\t<alt_id>[\t<species>\t<source>]: for a gene whose release id
// differs from the id EBI Atlas or Plant Reactome publish for it, the id those resources use.
// Release 70 re-identified tomato ("gene-Solyc01g086960.3" for Atlas's "Solyc01g086960.1"),
// globe artichoke and grapevine, and the expression / pathway data only attaches through
// atlas/new_old.lut.txt and reactome/id_crosswalk.tsv. Adding the linking id as an ALTERNATE ID
// (gene.alt_id) makes it searchable and gives it an "Alternate IDs" suggestion that resolves to
// the gene, the same way msu6_adder does for LOC_Os ids.
//
// Optional: a missing file degrades to a passthrough rather than breaking decorate.
var lut = {};
var file = path.join(__dirname, 'alt_id_crosswalk.tsv');
if (fs.existsSync(file)) {
  fs.readFileSync(file, 'utf8').split('\n').forEach(function (line) {
    if (!line || line[0] === '#') return;
    var f = line.split('\t');
    if (f.length < 2 || !f[0] || !f[1]) return;
    (lut[f[0]] = lut[f[0]] || []).push(f[1]);
  });
} else {
  console.error('alt_id_crosswalk_adder: alt_id_crosswalk.tsv not found — skipping');
}

module.exports = function() {
  console.error('alt_id_crosswalk_adder lut with', Object.keys(lut).length, 'genes');
  return through2.obj(function (gene, enc, done) {
    if (!_.isObject(gene)) {
      return done(new Error('alt_id_crosswalk_adder: gene is not an object'));
    }
    var hit = lut[gene._id];
    if (hit) {
      gene.alt_id = _.uniq((gene.alt_id || []).concat(hit));
    }
    this.push(gene);
    done();
  });
};
module.exports.lut = lut;
