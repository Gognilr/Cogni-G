/** Build-time trust pins for the 19 reviewed installer assets. Never populate from a user import.
 * Fingerprint = SHA-256 UTF-8(JSON.stringify({ manifest, payload })) of the installed asset.
 * The pack's self-reported payload hash alone is not a provenance proof.
 */
export const BUNDLED_PACK_DIGESTS: Readonly<Record<string, string>> = Object.freeze({
  'air-separation.cgpack': '8f5200b79c7a482e6b3ec51d4496edb93bd33f8532aef887247180ba15ae7620',
  'alkylation.cgpack': 'b6522f0cf2eccdb1f536611d519630bb83dc840521ab128384b746db397d7b55',
  'ammonia-synthesis.cgpack': 'c2669daf445f90e9d9417c5532e91f94dfa36efc2bda9c9a33b4ed27a8dab860',
  'aromatics-extraction.cgpack': '23051d9eac9ee1521e819ed015fc367fb1002447031621fd03fc51688eb87ba3',
  'catalytic-reforming.cgpack': 'be7a51cc48ea1333b9751a3153567a685edb191b27e97a67461cc9f3cccd6bd8',
  'chlor-alkali.cgpack': '8692e3629bf3616b29041e43013f5b2cc9a0f0aa90d5910d1fcd125f247d10b8',
  'coal-gasification.cgpack': '1d3fe94efdb3d7230bc71819d56d4ac395e894232430149f0ad9b56d0d5f5d8e',
  'ethylene-cracking.cgpack': 'c51bf41e0a031618776b67404d39637016197801c3e7d387e6fc4ec546665209',
  'fcc.cgpack': '9aae923fd0ccb4e92e8614910af4b0521d4033663ee7f9542f9b56a4127945c5',
  'fermentation.cgpack': '22f9b1d4ee4bb8127528cfe3c08d2ee5b754092af66854b9ff53604a47d05a2a',
  'hydrocracking.cgpack': '12577c6180dd9007e1450b46420ae60a4fc59128754848194a9af04521917a06',
  'li-battery-precursor.cgpack': '11c4d516a563da28f07bae5c353b1f3171323964813345683e7ef9de86363ac3',
  'methanol-to-olefins.cgpack': '27fcedcbb19e44fab1d0967ee90cca4ef38f37ff1d7d627d23d56b7288ddc322',
  'needle-coke-demo.cgpack': '7fb54fd653f8697a7f0d8a161cd3d37f029a8266f6e08ff677bb3d0f885ecdaf',
  'polyolefin-grade.cgpack': '4e69e0ab8e6b95046c21b0451229534900dc65c1292f6c52e6b763c3248cab7a',
  'pta-oxidation.cgpack': 'b76e803ed0c42d9b5ff0c5ec47e5caa7ea68b642f4a2a5276e649c57581365a2',
  'silicone-monomer.cgpack': 'fc15f9b7490f62b1fbbd4799fc9977d632f9911f85647a3cec7a1509d13fe0be',
  'styrene-butadiene.cgpack': 'b2e5e17fe72647df13aa6b50e68a1627894b1b97f0601673727de9072f92bc33',
  'sulfur-recovery.cgpack': 'f1718e4081d3d3b431d2d821dec7b014b5220976144eb54e5acee0b2cf5ee650',
});
