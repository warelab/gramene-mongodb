// species_rank.js — the ONE definition of genes.species_idx, which drives the order genomes are
// presented in (solr sorts on species_idx, and the genes indexes lead with it).
//
// It lives here because decorate.js and redecorate.js each had their own copy and they DISAGREED,
// on both the ranks and the fallback, so running the incremental path after a full decorate
// silently re-ordered every genome.
//
// GRAPEVINE SUBSITE ORDER (v5). This is NOT the Gramene main-release order, which leads with
// arabidopsis/rice/maize; on a grapevine pan-genome site the grape references lead.
//
// This is load-bearing, not cosmetic: 60_solr_genes.sh's freshness gate asserts that the lowest
// gene_idx in the solr core belongs to the genome mongo ranks species_idx:1. Rank 1 must therefore
// be the genome a user expects to see first.
//
// The two reference assemblies are the SAME genome at two annotation versions -- which is why the
// pathway crosswalk is called vv_orthologs.v3.v4.txt -- so the newer one leads:
//   vitis_viniferapn40024 taxon 29760020, "PN40024 v4", Vitvi-keyed, 35,197 genes. The CURRENT
//                         annotation, and the one the site itself targets: the grapevine entry in
//                         gramene-meta's demo.js sets targetTaxonId: 29760020 and aims curation at
//                         the same taxon. It is also the only Vitis genome that had pathways in v4.
//   vitis_vinifera        taxon 29760019, "PN40024 v3", VIT_-keyed, 29,971 genes. The superseded
//                         annotation. Still carried, and still the namespace the VIT_ Plant Reactome
//                         keys and vitis_synonym_adder target, which is why 25_reactome duplicates
//                         keys across the pair rather than rewriting onto one of them.
// Ranking v3 first would lead the site with the older annotation and disagree with targetTaxonId.
//
// A THIRD PN40024 genome was added 2026-12-09 and sits straight after those two:
//   vitis_viniferat2t     taxon 29760022, "Vitis vinifera T2T" (GCA_030704535.1, ASM3070453v1),
//                         Vitis<chr>g-keyed, 37,480 genes, core vitis_viniferat2t_core_5_116_5.
//                         It is NOT in this site's compara, so it has no gene trees, homologs or
//                         synteny, and it has no Atlas expression or Plant Reactome pathways. It
//                         groups with the other two PN40024 genomes rather than leading the site:
//                         rank 1 has to stay the genome the front end targets (29760020).
// Its taxon id is 29760022 and not 29760021 because its core is APPENDED to ensembl_db_info.json:
// maps/load.js numbers genomes that share an NCBI taxon in list order, so inserting it
// alphabetically would have moved vitis_zinfandel off 29760021 and re-keyed all of its genes.
//
// Then the 29 other Vitis assemblies alphabetically — cultivars and wild species interleaved. That
// ordering is a deliberate default, not a biological claim: no assembly-quality or cultivated-first
// ranking was available, so alphabetical is used and recorded here so it can be changed knowingly.
// Then the 8 outgroups.
//
// NB the maize system_name on this site is `zea_maysb73`, not the main release's `zea_mays`.
var speciesRank = {
  vitis_viniferapn40024       : 1,
  vitis_vinifera              : 2,
  vitis_viniferat2t           : 3,

  // the 29 other Vitis assemblies, alphabetical (a product ordering choice, documented)
  vitis_acerifolia            : 4,
  vitis_aestivalis            : 5,
  vitis_arizonica             : 6,
  vitis_berlanderi            : 7,
  vitis_cabfranc              : 8,
  vitis_cabsauvignon          : 9,
  vitis_carmenere             : 10,
  vitis_chardonnay            : 11,
  vitis_concord10x            : 12,
  vitis_corinthseeded         : 13,
  vitis_corinthseedless       : 14,
  vitis_flamepac              : 15,
  vitis_girdiana              : 16,
  vitis_malbecmagdeleine      : 17,
  vitis_malbecprunelard       : 18,
  vitis_merlot                : 19,
  vitis_monticola             : 20,
  vitis_mustangensis          : 21,
  vitis_nebbiolo              : 22,
  vitis_riesling              : 23,
  vitis_riparia               : 24,
  vitis_rotundifolia          : 25,
  vitis_rupestris             : 26,
  vitis_sylc12                : 27,
  vitis_syldvit3351           : 28,
  vitis_sylvs1                : 29,
  vitis_tempranilloalbillo    : 30,
  vitis_tempranillobenedicto  : 31,
  vitis_zinfandel             : 32,

  // outgroups last
  arabidopsis_thaliana        : 33,
  oryza_sativa                : 34,
  zea_maysb73                 : 35,
  sorghum_bicolor             : 36,
  solanum_lycopersicum        : 37,
  selaginella_moellendorffii  : 38,
  chlamydomonas_reinhardtii   : 39,
  drosophila_melanogaster     : 40
};

// Unnamed genomes fall back to taxon_id, which is always far above the named ranks (the smallest
// synthetic taxon id here is 3055001 against a maximum rank of 40), so the named tiers always sort
// first. All 40 genomes of this release are named above, so the fallback should never fire — it is
// kept so that adding a core does not silently produce an undefined species_idx.
function rankFor(obj) {
  var r = speciesRank[obj.system_name];
  return (r === undefined) ? obj.taxon_id : r;
}

module.exports = { speciesRank: speciesRank, rankFor: rankFor };
