#!/usr/bin/env node
var through2 = require('through2');
var _ = require('lodash');
// OsNipp_IRGSP_MSU_lut.json maps each rice gene _id (RAP-DB Os##g####### / organellar
// gene-*) to its MSU/RGAP locus ids, as { MSU_id: "LOC_Os..." }. Since 0a44ab3 it is
// RAP-DB's RAP-MSU correspondence, which names MSU7 loci. We add those LOC_Os ids
// as ALTERNATE IDS (gene.alt_id), so they are searchable and get an "Alternate IDs"
// suggestion that resolves to the primary rice gene (like Sobic./GRMZM/Vitvi for the
// other species). Optional: if the LUT isn't present this adder degrades to a
// passthrough rather than crashing the whole decorate pipeline at load time.
var lut = {};
try {
  lut = require('./OsNipp_IRGSP_MSU_lut.json');
} catch (e) {
  console.error('msu6_adder: OsNipp_IRGSP_MSU_lut.json not found — skipping MSU rice alt ids');
}
// OsNipp_IRGSP_MSU6_lut.json has the same shape and gives a rice gene's MSU6 locus, which
// goes into gene.MSU_id (a string, as in releases before 70). BAR's rice eFP knows MSU6
// names only, and gramene-search's eFP tab reads MSU_id before alt_id. make_msu6_lut.js
// builds it from the hand-made table that 0a44ab3 replaced, keeping only the entries
// RAP-DB agrees with (26,865) or cannot contradict: 344 loci that it gives to no gene and
// that sit where the gene does. That is 27,209 genes. msu6_id_patch.js writes the same
// values into a database that is already loaded.
var msu6Lut = {};
try {
  msu6Lut = require('./OsNipp_IRGSP_MSU6_lut.json');
} catch (e) {
  console.error('msu6_adder: OsNipp_IRGSP_MSU6_lut.json not found — skipping gene.MSU_id');
}

module.exports = function() {
  console.error("msu6_adder lut with ",Object.keys(lut).length," genes; MSU6 lut with ",Object.keys(msu6Lut).length);
  return through2.obj(function (gene, enc, done) {
    var that = this;

    if(!_.isObject(gene)) {
      throw new Error('gene is lacking needed info');
    }
    var hit = lut[gene._id];
    if (hit && hit.MSU_id) {
      if (!gene.hasOwnProperty('alt_id')) gene.alt_id = [];
      // MSU_id is a string for the usual 1:1 case and an ARRAY for the 459 RAP loci that
      // RAP-DB maps to more than one MSU gene. The old hand-made LUT was scalar-only and
      // could not express those; gene.alt_id is an array and holds them all.
      gene.alt_id = gene.alt_id.concat(hit.MSU_id);
      gene.alt_id = _.uniq(gene.alt_id);
    }
    var msu6 = msu6Lut[gene._id];
    if (msu6 && msu6.MSU_id && gene.system_name === 'oryza_sativa') {
      gene.MSU_id = msu6.MSU_id;
    }
    that.push(gene);
    done();
  });

}
