#!/usr/bin/env node
// Builds OsNipp_IRGSP_MSU6_lut.json: each rice gene's MSU6 locus, for BAR's rice eFP.
//
//   node make_msu6_lut.js <old hand-made LUT> <RAP-DB LUT> > OsNipp_IRGSP_MSU6_lut.json
//
// <old hand-made LUT> is search/OsNipp_IRGSP_MSU_lut.json before 0a44ab3
// (git show 0a44ab3^:search/OsNipp_IRGSP_MSU_lut.json): MSU6 names, scalar, 33,938
// entries, and 1 in 5 of them wrong. <RAP-DB LUT> is the same file from 0a44ab3 on:
// RAP-DB's RAP-MSU correspondences, which name MSU7 loci.
//
// An old entry is kept when either
//   - RAP-DB gives the same locus for that gene, or
//   - RAP-DB gives the locus to no gene at all (so it may be an MSU6-only name), and the
//     locus is on the gene's own chromosome, it was not copied from the row above, and
//     it sits where the gene does: its LOC number is within 20 (two loci) of the range
//     of LOC numbers RAP-DB gives the gene's nearest mapped neighbours, four loci on
//     each side.
// Everything else is dropped: a locus on another chromosome, a value copied from the
// row above, a locus that RAP-DB gives to a different gene, or one far from the gene.
// Keys and values keep the old file's shape: { "<gene id>": { "MSU_id": "LOC_Os..." } }.
'use strict';
const fs = require('fs');
const [oldPath, rapdbPath] = process.argv.slice(2);
if (!rapdbPath) { console.error('usage: make_msu6_lut.js <old LUT> <RAP-DB LUT>'); process.exit(2); }
const oldLut = JSON.parse(fs.readFileSync(oldPath, 'utf8'));
const rapLut = JSON.parse(fs.readFileSync(rapdbPath, 'utf8'));
const asList = v => (v === undefined || v === null ? [] : [].concat(v));
const chrom = id => { const m = /^(?:LOC_)?Os(\d\d)/.exec(id); return m ? m[1] : null; };

const rap = {};          // gene id -> RAP-DB loci
const owners = {};       // locus -> gene ids RAP-DB gives it to
for (const [g, e] of Object.entries(rapLut)) {
  rap[g] = asList(e && e.MSU_id);
  for (const l of rap[g]) (owners[l] = owners[l] || []).push(g);
}

// The range of LOC numbers RAP-DB gives the nearest mapped genes around a RAP id.
const locNum = l => Number(/^LOC_Os\d\dg(\d+)/.exec(l)[1]);
const byChrom = {};
for (const g of Object.keys(rap)) {
  if (!g.startsWith('Os') || !rap[g].length) continue;
  (byChrom[chrom(g)] = byChrom[chrom(g)] || []).push(g);
}
for (const c in byChrom) byChrom[c].sort();
const NEIGHBOURS = 4, SLACK = 20;
function neighbourRange(g) {
  const genes = byChrom[chrom(g)] || [];
  let i = 0;
  while (i < genes.length && genes[i] < g) i++;
  const nums = [];
  const take = (from, step) => {
    let n = 0;
    for (let j = from; j >= 0 && j < genes.length && n < NEIGHBOURS; j += step) {
      if (genes[j] === g) continue;
      for (const l of rap[genes[j]]) { nums.push(locNum(l)); n++; }
    }
  };
  take(i - 1, -1);
  take(i, 1);
  return nums.length ? [Math.min(...nums), Math.max(...nums)] : null;
}

const keys = Object.keys(oldLut).sort();
const out = {};
const counts = {};
const count = k => { counts[k] = (counts[k] || 0) + 1; };
keys.forEach((g, i) => {
  const m = oldLut[g] && oldLut[g].MSU_id;
  if (!m) { count('empty'); return; }
  if (typeof m !== 'string') throw new Error(`${g}: old value is not a string`);
  if ((rap[g] || []).includes(m)) { out[g] = { MSU_id: m }; count('kept: agrees with RAP-DB'); return; }
  if (chrom(m) !== chrom(g)) { count('dropped: another chromosome'); return; }
  const prev = i > 0 && oldLut[keys[i - 1]] && oldLut[keys[i - 1]].MSU_id;
  if (prev === m) { count('dropped: copied from the row above'); return; }
  if (owners[m]) { count('dropped: RAP-DB gives the locus to another gene'); return; }
  const range = g.startsWith('Os') ? neighbourRange(g) : null;
  if (!range || locNum(m) < range[0] - SLACK || locNum(m) > range[1] + SLACK) {
    count('dropped: far from where the gene sits'); return;
  }
  out[g] = { MSU_id: m }; count('kept: locus in no RAP-DB mapping');
});

// Checks: nothing kept may contradict RAP-DB or the chromosome rule.
for (const [g, { MSU_id: m }] of Object.entries(out)) {
  if (g.startsWith('Os') && chrom(m) !== chrom(g)) throw new Error(`${g} ${m}: chromosome`);
  if (owners[m] && !(rap[g] || []).includes(m)) throw new Error(`${g} ${m}: RAP-DB gives it to ${owners[m]}`);
}
const n = Object.keys(out).length;
const kept = (counts['kept: agrees with RAP-DB'] || 0) + (counts['kept: locus in no RAP-DB mapping'] || 0);
if (n !== kept) throw new Error(`kept ${n}, counted ${kept}`);
for (const [k, v] of Object.entries(counts).sort()) console.error(`${k}: ${v}`);
console.error(`written: ${n} genes`);
process.stdout.write(JSON.stringify(out) + '\n');
