#!/usr/bin/env node
// apply_id_crosswalk.js <id_crosswalk.tsv> <genes_to_pathways.json> [genes_to_pathways.raw.json]
//
// Plant Reactome keys its projections on the gene ids of the annotation it was built against.
// When a genome is re-annotated (or Ensembl re-ids it) those keys stop matching this release's
// gene _ids, doc_merger finds nothing, and the whole species silently ships with no pathways:
// release 70 lost tomato (ids gained a "gene-" prefix and new version suffixes), globe artichoke
// ("gene-" prefix), Medicago (gene1234 -> MtrunA17_...) and grapevine (Vitvi -> Vitis) this way.
//
// id_crosswalk.tsv is <new_id>\t<old_id>[\t<species>]. For each row whose old id has an entry,
// the entry is COPIED onto the new id (the old key stays, harmlessly). The old id is looked up
// in the final file first, then in the raw one, because update_vv.pl renames some Vitvi keys to
// VIT_ before this runs. Several old ids mapping to one new id are merged. A new id that already
// has an entry is left alone. Writes via a temp file and rename; prints per-species counts.
'use strict';
const fs = require('fs');
const [lutFile, jsonFile, rawFile] = process.argv.slice(2);
if (!lutFile || !jsonFile) { console.error('usage: apply_id_crosswalk.js <id_crosswalk.tsv> <genes_to_pathways.json> [raw.json]'); process.exit(2); }
const d = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
const raw = rawFile && fs.existsSync(rawFile) ? JSON.parse(fs.readFileSync(rawFile, 'utf8')) : {};
const preexisting = new Set(Object.keys(d));
const stats = {};
function merge(dst, src) {
  const dp = dst.annotations.pathways, sp = src.annotations.pathways;
  const have = new Set(dp.entries.map(e => e.id));
  sp.entries.forEach(e => { if (!have.has(e.id)) dp.entries.push(e); });
  dp.ancestors = Array.from(new Set((dp.ancestors || []).concat(sp.ancestors || [])));
  (src.xrefs || []).forEach(x => {
    const mine = (dst.xrefs = dst.xrefs || []).find(y => y.db === x.db);
    if (mine) mine.ids = Array.from(new Set(mine.ids.concat(x.ids))); else dst.xrefs.push(JSON.parse(JSON.stringify(x)));
  });
}
fs.readFileSync(lutFile, 'utf8').split('\n').forEach(line => {
  if (!line || line[0] === '#') return;
  const [neu, old, species] = line.split('\t');
  const s = (stats[species || '?'] = stats[species || '?'] || { rows: 0, copied: 0, merged: 0, no_entry: 0, kept: 0 });
  s.rows++;
  const src = d[old] || raw[old];
  if (!src || !(((src.annotations || {}).pathways || {}).entries || []).length) { s.no_entry++; return; }
  if (preexisting.has(neu)) { s.kept++; return; }
  if (d[neu]) { merge(d[neu], src); s.merged++; }
  else { d[neu] = JSON.parse(JSON.stringify(src)); s.copied++; }
});
const tmp = jsonFile + '.tmp.' + process.pid;
fs.writeFileSync(tmp, JSON.stringify(d, null, 2));
fs.renameSync(tmp, jsonFile);
Object.keys(stats).sort().forEach(k => console.error('  ' + k + ': ' + JSON.stringify(stats[k])));
const total = Object.values(stats).reduce((a, s) => a + s.copied, 0);
console.error('apply_id_crosswalk: ' + total + ' gene ids gained a pathway entry');
// A species in the table that ends up with nothing means its crosswalk no longer matches what
// Plant Reactome publishes -- exactly the silent loss this script exists to prevent.
const empty = Object.keys(stats).filter(k => stats[k].copied + stats[k].merged + stats[k].kept === 0);
if (empty.length) { console.error('EMPTY: no pathway entry reached any gene of: ' + empty.join(', ')); process.exit(1); }
